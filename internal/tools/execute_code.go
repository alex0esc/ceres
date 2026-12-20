package tools

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/alex0esc/ceres/pkg/appconfig"
	"github.com/alex0esc/ceres/pkg/config"
	"github.com/alex0esc/ceres/pkg/handles"
	"github.com/alex0esc/ceres/pkg/tool"
	risor "github.com/deepnoodle-ai/risor/go/v3"
)

const (
	defaultExecuteCodeMaxSteps           int64 = 100_000
	defaultExecuteCodeMaxAllocationUnits int64 = 50_000
	executeCodeTimeout                         = 10 * time.Second
	executeCodeMaxDepth                        = 400
	defaultExecuteCodeMaxOutputBytes           = 16 << 10
)

// executeCodeLimits holds the configurable resource limits for execute_code.
// They are read once from the global app config
// (tool_settings.execute_code.*) when the tool is registered. The wall-clock
// timeout and the maximum call depth are fixed safety bounds; source size is
// capped only by Risor's built-in maximum (1,048,576 code points).
type executeCodeLimits struct {
	MaxSteps           int64
	MaxAllocationUnits int64
	MaxOutputBytes     int
}

func defaultExecuteCodeLimits() executeCodeLimits {
	return executeCodeLimits{
		MaxSteps:           defaultExecuteCodeMaxSteps,
		MaxAllocationUnits: defaultExecuteCodeMaxAllocationUnits,
		MaxOutputBytes:     defaultExecuteCodeMaxOutputBytes,
	}
}

func executeCodeLimitsFromConfig(cfg *config.Config) executeCodeLimits {
	defaults := defaultExecuteCodeLimits()
	return executeCodeLimits{
		MaxSteps:           config.ReadEntry(cfg, "tool_settings.execute_code.max_steps", defaults.MaxSteps),
		MaxAllocationUnits: config.ReadEntry(cfg, "tool_settings.execute_code.max_allocation_units", defaults.MaxAllocationUnits),
		MaxOutputBytes:     config.ReadEntry(cfg, "tool_settings.execute_code.max_output_bytes", defaults.MaxOutputBytes),
	}
}

func (l executeCodeLimits) validate() error {
	if l.MaxSteps <= 0 {
		return fmt.Errorf("tool_settings.execute_code.max_steps must be greater than 0")
	}
	if l.MaxAllocationUnits <= 0 {
		return fmt.Errorf("tool_settings.execute_code.max_allocation_units must be greater than 0")
	}
	if l.MaxOutputBytes <= 0 {
		return fmt.Errorf("tool_settings.execute_code.max_output_bytes must be greater than 0")
	}
	return nil
}

// ExecuteCodeTool evaluates simple, side-effect-free Risor expression programs
// directly in the Ceres process. It is deliberately independent of the sandbox
// containers: there is no filesystem, process, or network access because the
// Risor language exposes none of those, and no Docker connection or per-agent
// sandbox is needed. Resource use is bounded by configurable step, allocation
// unit, depth, wall-clock, source-size, and output limits.
type ExecuteCodeTool struct {
	limits  executeCodeLimits
	env     *risor.Env
	initErr error
}

// NewExecuteCodeTool constructs an ExecuteCodeTool, reading its limits from the
// global app config when it has been loaded.
func NewExecuteCodeTool() ExecuteCodeTool {
	limits := defaultExecuteCodeLimits()
	if appconfig.Loaded() {
		limits = executeCodeLimitsFromConfig(appconfig.Get())
	}
	executeTool, err := newExecuteCodeToolWithLimits(limits)
	if err != nil {
		executeTool.initErr = err
	}
	return executeTool
}

func newExecuteCodeToolWithLimits(limits executeCodeLimits) (ExecuteCodeTool, error) {
	if err := limits.validate(); err != nil {
		return ExecuteCodeTool{limits: limits}, err
	}
	env, err := risor.NewEnv(
		risor.Groups("math"),
		risor.Limits{
			Steps:      limits.MaxSteps,
			Allocation: limits.MaxAllocationUnits,
			Deadline:   executeCodeTimeout,
			Depth:      executeCodeMaxDepth,
		},
	)
	if err != nil {
		return ExecuteCodeTool{limits: limits}, err
	}
	return ExecuteCodeTool{limits: limits, env: env}, nil
}

func (ExecuteCodeTool) Name() string {
	return "execute_code"
}

func (t ExecuteCodeTool) Description() string {
	return fmt.Sprintf("Evaluates a simple, side-effect-free Risor program in-process and returns the JSON value of its final expression as {\"result\": ...}. "+
		"Syntax is TypeScript-like, NOT Python: write zero or more `const name = expr;` lines, then one final expression (whose value is returned); there is no print, return, loop, or assignment/reassignment. "+
		"Lists are `[1, 2]`, maps `{a: 1, b: \"x\"}`, lambdas `x => x * 2` or `(a, b) => a + b`, conditionals `if (cond) { a } else { b }`, local blocks `{ const t = ...; expr }`. "+
		"Use `range(...)` and list methods (`map`, `filter`, `reduce`, `sum`, `sortBy`, ...) instead of loops; string/map methods and `math.*` (`math.sqrt`, `math.pi`, ...) are available. "+
		"Recursive lambdas need typed parameters and return type, e.g. `const fact = (n: int): int => if (n <= 1) { 1 } else { n * fact(n - 1) }; fact(5)`. "+
		"Example: `const xs = range(1, 6); xs.map(x => x * x).sum()`. "+
		"The code has NO access to the sandbox, filesystem, network, or other agents, and needs no sandbox container. "+
		"Limits: max %d steps, %d allocation units, %s runtime, depth %d, %d bytes output; source size is capped only by Risor's built-in limit of %d code points.",
		t.limits.MaxSteps, t.limits.MaxAllocationUnits, executeCodeTimeout, executeCodeMaxDepth, t.limits.MaxOutputBytes, risor.MaxSource,
	)
}

func (ExecuteCodeTool) Parameters() map[string]any {
	return map[string]any{
		"type": "object",
		"properties": map[string]any{
			"code": map[string]any{
				"type":        "string",
				"description": "Risor source: zero or more `const name = expr;` lines followed by one final expression whose value is returned. Not Python; no loops, statements, or print. Example: \"const xs = range(1, 6); xs.map(x => x * x).sum()\".",
			},
		},
		"required":             []string{"code"},
		"additionalProperties": false,
	}
}

func (t ExecuteCodeTool) Handler() tool.ToolHandler {
	return func(ctx context.Context, argumentsJSON string, _ handles.AgentHandle) (result string, err error) {
		defer func() {
			if r := recover(); r != nil {
				result = ""
				err = fmt.Errorf("execute_code: internal panic: %v", r)
			}
		}()

		if t.initErr != nil {
			return "", fmt.Errorf("execute_code: invalid configuration: %w", t.initErr)
		}
		if t.env == nil {
			return "", fmt.Errorf("execute_code: tool is not initialized")
		}

		var args struct {
			Code string `json:"code"`
		}
		if err := json.Unmarshal([]byte(argumentsJSON), &args); err != nil {
			return "", fmt.Errorf("execute_code: invalid arguments: %w", err)
		}
		if strings.TrimSpace(args.Code) == "" {
			return "", fmt.Errorf("execute_code: code must not be empty")
		}

		runCtx, cancel := context.WithTimeout(ctx, executeCodeTimeout)
		defer cancel()

		expr, err := risor.Parse(args.Code)
		if err != nil {
			return "", fmt.Errorf("execute_code: %w", err)
		}
		prog, err := t.env.CompileContext(runCtx, expr)
		if err != nil {
			return "", fmt.Errorf("execute_code: %w", err)
		}
		value, err := prog.Run(runCtx, nil)
		if err != nil {
			return "", fmt.Errorf("execute_code: %w", err)
		}

		// JSONText's text limit is measured in 64-unit blocks of UTF-16
		// weight. A limit of max_output_bytes/64 allows at most about
		// max_output_bytes characters; the byte check below enforces the exact
		// configured byte cap (including non-ASCII JSON).
		text, err := risor.JSONText(value, risor.TextLimit(int64(t.limits.MaxOutputBytes/64)))
		if err != nil {
			if risorErrorCode(err) == "allocation-exceeded" {
				return "", fmt.Errorf("execute_code: output exceeds the limit of %d bytes", t.limits.MaxOutputBytes)
			}
			return "", fmt.Errorf("execute_code: failed to encode result: %w", err)
		}
		if len(text) > t.limits.MaxOutputBytes {
			return "", fmt.Errorf("execute_code: output exceeds the limit of %d bytes", t.limits.MaxOutputBytes)
		}

		return marshalResult("execute_code", struct {
			Result json.RawMessage `json:"result"`
		}{Result: json.RawMessage(text)})
	}
}

func risorErrorCode(err error) string {
	var risorErr *risor.Error
	if errors.As(err, &risorErr) && risorErr != nil && len(risorErr.Diagnostics) > 0 {
		return risorErr.Diagnostics[0].Code
	}
	return ""
}
