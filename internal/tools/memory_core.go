package tools

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"github.com/alex0esc/ceres/internal/corememory"
	"github.com/alex0esc/ceres/pkg/config"
	"github.com/alex0esc/ceres/pkg/handles"
	"github.com/alex0esc/ceres/pkg/tool"
)

// MemoryCoreTool manages a small, persistent key-value core memory that is
// appended to the agent's system prompt.
type MemoryCoreTool struct{}

// NewMemoryCoreTool constructs a MemoryCoreTool. The token budget is configured
// per agent and read in the handler.
func NewMemoryCoreTool() MemoryCoreTool {
	return MemoryCoreTool{}
}

func (MemoryCoreTool) Name() string {
	return "memory_core"
}

func (MemoryCoreTool) Description() string {
	return "Your own persistent core memory: a key-value table shown in your system prompt inside the <core_memory> tags. " +
		"If there are no <core_memory> tags in your system prompt, your core memory is currently empty. " +
		"Each call sets one entry: 'key' (short, no whitespace, e.g. script_list) and 'value' (e.g. pdf, browser), replacing its old value; an empty 'value' deletes the entry. " +
		"Changes are written to the database immediately, though the system prompt and its <core_memory> block only refresh when the chat reloads (clear, compression, or restart); " +
		"the prompt may still show the old contents, but always work with the memory as you just updated it. " +
		"The budget limits the total tokens across the sum of all keys and values and it is shown in the tool result. " +
		"This is your memory: decide yourself what to keep, move elsewhere, or remove. Deleting entries is fine; do not keep shortening entries until they become an incomprehensible word soup."
}

func (MemoryCoreTool) Parameters() map[string]any {
	return map[string]any{
		"type": "object",
		"properties": map[string]any{
			"key": map[string]any{
				"type":        "string",
				"description": "Entry key, e.g. script_list. Must not be empty or contain whitespace.",
			},
			"value": map[string]any{
				"type":        "string",
				"description": "New value for the key, replacing its previous value. An empty string deletes the entry.",
			},
		},
		"required":             []string{"key", "value"},
		"additionalProperties": false,
	}
}

func (MemoryCoreTool) Handler() tool.ToolHandler {
	return func(ctx context.Context, argumentsJSON string, handle handles.AgentHandle) (string, error) {
		agentName := strings.TrimSpace(handle.Name())
		if agentName == "" {
			return "", fmt.Errorf("memory_core: agent handle returned empty name")
		}

		var args struct {
			Key   string `json:"key"`
			Value string `json:"value"`
		}
		if err := json.Unmarshal([]byte(argumentsJSON), &args); err != nil {
			return "", fmt.Errorf("memory_core: invalid arguments: %w", err)
		}

		maxTokens := config.ReadEntry(handle.Config(), "tool_settings.memory_core.max_tokens", int64(1000))
		if maxTokens <= 0 {
			return "", fmt.Errorf("memory_core: tool_settings.memory_core.max_tokens must be positive")
		}

		result, err := corememory.Set(ctx, agentName, args.Key, args.Value, maxTokens)
		if err != nil {
			var setErr *corememory.SetError
			if errors.As(err, &setErr) {
				return marshalResult("memory_core", struct {
					Status      string `json:"status"`
					Error       string `json:"error"`
					Tokens      int64  `json:"old_tokens"`
					WouldTokens int64  `json:"new_tokens"`
					Budget      int64  `json:"token_budget"`
				}{
					Status:      "error",
					Error:       "memory_core: " + setErr.Reason,
					Tokens:      setErr.Tokens,
					Budget:      maxTokens,
					WouldTokens: setErr.WouldTokens,
				})
			}
			return "", fmt.Errorf("memory_core: %w", err)
		}

		return marshalResult("memory_core", struct {
			Status         string `json:"status"`
			PreviousTokens int64  `json:"old_tokens"`
			Tokens         int64  `json:"new_tokens"`
			Budget         int64  `json:"token_budget"`
		}{
			Status:         "ok",
			Tokens:         result.Tokens,
			PreviousTokens: result.PreviousTokens,
			Budget:         maxTokens,
		})
	}
}
