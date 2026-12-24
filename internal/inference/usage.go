package inference

import (
	"encoding/json"
	"strings"

	"github.com/alex0esc/ceres/internal/history"
)

// UsageBreakdown estimates the context composition, including the system
// prompt and the full serialized tool definitions sent with every request.
func (client *Client) UsageBreakdown() history.UsageBreakdown {
	client.mutex.Lock()
	breakdown := client.history.UsageBreakdown()
	systemPrompt := client.effectiveSystemPromptLocked()
	var toolsJSON []byte
	if len(client.toolParams) > 0 {
		toolsJSON, _ = json.Marshal(client.toolParams)
	}
	client.mutex.Unlock()

	var overhead strings.Builder
	overhead.WriteString(systemPrompt)
	overhead.Write(toolsJSON)
	breakdown.System = history.EstimateTokens(overhead.String())
	return breakdown
}
