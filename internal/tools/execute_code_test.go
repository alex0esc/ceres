package tools

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/alex0esc/ceres/pkg/config"
)

func runExecuteCode(t *testing.T, tool ExecuteCodeTool, code string) (string, error) {
	t.Helper()
	args, err := json.Marshal(map[string]string{"code": code})
	if err != nil {
		t.Fatalf("marshal arguments: %v", err)
	}
	out, err := tool.Handler()(context.Background(), string(args), nil)
	if err != nil {
		return "", err
	}
	var result struct {
		Result json.RawMessage `json:"result"`
	}
	if err := json.Unmarshal([]byte(out), &result); err != nil {
		t.Fatalf("tool result is not valid JSON: %v (%q)", err, out)
	}
	return string(result.Result), nil
}

func newTestExecuteCodeTool(t *testing.T, limits executeCodeLimits) ExecuteCodeTool {
	t.Helper()
	executeTool, err := newExecuteCodeToolWithLimits(limits)
	if err != nil {
		t.Fatalf("create execute_code tool: %v", err)
	}
	return executeTool
}

func TestExecuteCodeArithmetic(t *testing.T) {
	// The handler ignores the agent handle entirely, so nil proves the tool
	// works without an agent/sandbox.
	executeTool := newTestExecuteCodeTool(t, defaultExecuteCodeLimits())
	result, err := runExecuteCode(t, executeTool, "2 + 3 * 4")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if want := "14"; result != want {
		t.Fatalf("result = %q, want %q", result, want)
	}
}

func TestExecuteCodeConstBindingsAndMath(t *testing.T) {
	executeTool := newTestExecuteCodeTool(t, defaultExecuteCodeLimits())
	code := `
const xs = range(1, 6);
{
  sum: xs.sum(),
  squares: xs.map(x => x * x),
  root: math.sqrt(16),
}
`
	result, err := runExecuteCode(t, executeTool, code)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if want := `{"root":4,"squares":[1,4,9,16,25],"sum":15}`; result != want {
		t.Fatalf("result = %q, want %q", result, want)
	}
}

func TestExecuteCodePrimes(t *testing.T) {
	executeTool := newTestExecuteCodeTool(t, defaultExecuteCodeLimits())
	code := `
const isPrime = (n: int): bool => n >= 2 && range(2, n).every(d => n % d != 0);
range(2, 101).filter(isPrime)
`
	result, err := runExecuteCode(t, executeTool, code)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if want := `[2,3,5,7,11,13,17,19,23,29,31,37,41,43,47,53,59,61,67,71,73,79,83,89,97]`; result != want {
		t.Fatalf("result = %q, want %q", result, want)
	}
}

func TestExecuteCodeStringResult(t *testing.T) {
	executeTool := newTestExecuteCodeTool(t, defaultExecuteCodeLimits())
	result, err := runExecuteCode(t, executeTool, `"hello"`)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if want := `"hello"`; result != want {
		t.Fatalf("result = %q, want %q", result, want)
	}
}

func TestExecuteCodeOutputLimitBoundary(t *testing.T) {
	executeTool := newTestExecuteCodeTool(t, defaultExecuteCodeLimits())
	t.Run("fits", func(t *testing.T) {
		result, err := runExecuteCode(t, executeTool, `"x".repeat(16000)`)
		if err != nil {
			t.Fatalf("unexpected error for 16002-byte JSON result: %v", err)
		}
		if len(result) > defaultExecuteCodeMaxOutputBytes {
			t.Fatalf("result length %d exceeds default max %d", len(result), defaultExecuteCodeMaxOutputBytes)
		}
	})
	t.Run("too large", func(t *testing.T) {
		_, err := runExecuteCode(t, executeTool, `"x".repeat(16383)`)
		if err == nil || !strings.Contains(strings.ToLower(err.Error()), "output") {
			t.Fatalf("expected output-limit error just above 16 KiB, got %v", err)
		}
	})
}

func TestExecuteCodeErrors(t *testing.T) {
	executeTool := newTestExecuteCodeTool(t, defaultExecuteCodeLimits())
	tests := []struct {
		name     string
		code     string
		contains string
	}{
		{name: "syntax error", code: "1 +", contains: "parse"},
		{name: "unknown name", code: "missing", contains: "missing"},
		{name: "loop not supported", code: "for (const x of [1]) { x }", contains: "parse"},
		{name: "no output expression", code: "const x = 1;", contains: "unexpected end"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			_, err := runExecuteCode(t, executeTool, tt.code)
			if err == nil {
				t.Fatalf("expected an error for %q", tt.code)
			}
			if !strings.Contains(strings.ToLower(err.Error()), tt.contains) {
				t.Fatalf("error %q does not contain %q", err.Error(), tt.contains)
			}
		})
	}
}

func TestExecuteCodeEmptyArguments(t *testing.T) {
	executeTool := newTestExecuteCodeTool(t, defaultExecuteCodeLimits())
	t.Run("empty code", func(t *testing.T) {
		_, err := runExecuteCode(t, executeTool, "   ")
		if err == nil || !strings.Contains(err.Error(), "must not be empty") {
			t.Fatalf("expected empty-code error, got %v", err)
		}
	})
	t.Run("invalid JSON", func(t *testing.T) {
		_, err := executeTool.Handler()(context.Background(), "{", nil)
		if err == nil || !strings.Contains(err.Error(), "invalid arguments") {
			t.Fatalf("expected invalid-arguments error, got %v", err)
		}
	})
}

func TestExecuteCodeLimits(t *testing.T) {
	t.Run("step limit", func(t *testing.T) {
		limits := defaultExecuteCodeLimits()
		limits.MaxSteps = 100
		executeTool := newTestExecuteCodeTool(t, limits)
		_, err := runExecuteCode(t, executeTool, "range(0, 1000).sum()")
		if err == nil || !strings.Contains(strings.ToLower(err.Error()), "steps") {
			t.Fatalf("expected step-limit error, got %v", err)
		}
	})

	t.Run("allocation limit", func(t *testing.T) {
		limits := defaultExecuteCodeLimits()
		limits.MaxAllocationUnits = 10
		executeTool := newTestExecuteCodeTool(t, limits)
		_, err := runExecuteCode(t, executeTool, "[1,2,3,4,5,6,7,8,9,10,11,12]")
		if err == nil || !strings.Contains(strings.ToLower(err.Error()), "allocation") {
			t.Fatalf("expected allocation-limit error, got %v", err)
		}
	})

	t.Run("depth limit", func(t *testing.T) {
		executeTool := newTestExecuteCodeTool(t, defaultExecuteCodeLimits())
		code := "const down = (n: int): int => if (n <= 0) { 0 } else { down(n - 1) }; down(500)"
		_, err := runExecuteCode(t, executeTool, code)
		if err == nil || !strings.Contains(strings.ToLower(err.Error()), "depth") {
			t.Fatalf("expected depth-limit error, got %v", err)
		}
	})

	t.Run("timeout", func(t *testing.T) {
		limits := defaultExecuteCodeLimits()
		limits.MaxSteps = 100_000_000
		executeTool := newTestExecuteCodeTool(t, limits)
		code := "const fib = (n: int): int => if (n < 2) { n } else { fib(n - 1) + fib(n - 2) }; fib(30)"
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Millisecond)
		defer cancel()
		args, err := json.Marshal(map[string]string{"code": code})
		if err != nil {
			t.Fatalf("marshal arguments: %v", err)
		}
		_, err = executeTool.Handler()(ctx, string(args), nil)
		if err == nil {
			t.Fatalf("expected timeout error, got nil")
		}
		msg := strings.ToLower(err.Error())
		if !strings.Contains(msg, "deadline") && !strings.Contains(msg, "cancel") {
			t.Fatalf("expected deadline/cancel error, got %v", err)
		}
	})

	t.Run("output limit", func(t *testing.T) {
		executeTool := newTestExecuteCodeTool(t, defaultExecuteCodeLimits())
		_, err := runExecuteCode(t, executeTool, `"x".repeat(40000)`)
		if err == nil || !strings.Contains(strings.ToLower(err.Error()), "output") {
			t.Fatalf("expected output-limit error, got %v", err)
		}
	})
}

func TestExecuteCodeInvalidLimits(t *testing.T) {
	limits := defaultExecuteCodeLimits()
	limits.MaxSteps = 0
	if _, err := newExecuteCodeToolWithLimits(limits); err == nil || !strings.Contains(err.Error(), "max_steps") {
		t.Fatalf("expected max_steps validation error, got %v", err)
	}
}

func TestExecuteCodeDefaultTool(t *testing.T) {
	result, err := runExecuteCode(t, NewExecuteCodeTool(), "6 * 7")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if want := "42"; result != want {
		t.Fatalf("result = %q, want %q", result, want)
	}
}

func TestExecuteCodeDescriptionContainsSyntax(t *testing.T) {
	description := NewExecuteCodeTool().Description()
	for _, want := range []string{"NOT Python", "const name = expr;", "x => x * 2", "if (cond) { a } else { b }", "Recursive lambdas need typed parameters"} {
		if !strings.Contains(description, want) {
			t.Fatalf("description does not contain %q:\n%s", want, description)
		}
	}
}

func TestExecuteCodeLimitsFromConfig(t *testing.T) {
	path := filepath.Join(t.TempDir(), "appconfig.toml")
	content := `[tool_settings]
  execute_code.max_steps = 1234
  execute_code.max_allocation_units = 5678
  execute_code.max_output_bytes = 4096
`
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatalf("write config: %v", err)
	}
	cfg, err := config.New(path)
	if err != nil {
		t.Fatalf("load config: %v", err)
	}
	got := executeCodeLimitsFromConfig(cfg)
	want := executeCodeLimits{
		MaxSteps:           1234,
		MaxAllocationUnits: 5678,
		MaxOutputBytes:     4096,
	}
	if got != want {
		t.Fatalf("limits = %+v, want %+v", got, want)
	}
}

func TestExecuteCodeDefaultLimitsInsertedIntoConfig(t *testing.T) {
	path := filepath.Join(t.TempDir(), "appconfig.toml")
	if err := os.WriteFile(path, []byte("[tool_settings]\n"), 0o644); err != nil {
		t.Fatalf("write config: %v", err)
	}
	cfg, err := config.New(path)
	if err != nil {
		t.Fatalf("load config: %v", err)
	}
	if got, want := executeCodeLimitsFromConfig(cfg), defaultExecuteCodeLimits(); got != want {
		t.Fatalf("limits = %+v, want %+v", got, want)
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read config: %v", err)
	}
	for _, key := range []string{
		"execute_code.max_steps = 100000",
		"execute_code.max_allocation_units = 50000",
		"execute_code.max_output_bytes = 16384",
	} {
		if !strings.Contains(string(raw), key) {
			t.Fatalf("config does not contain %q:\n%s", key, string(raw))
		}
	}
}
