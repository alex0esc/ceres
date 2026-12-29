package history

import "unicode/utf8"

const imageTokenEstimate int64 = 1000

// UsageBreakdown is an estimate of how the context is distributed across the
// conversation roles. Text tokens are derived from the stored text fields,
// while every image is approximated as a fixed number of tokens for its role.
// Entries appended by tools count as tool output.
type UsageBreakdown struct {
	System     int64
	Reasoning  int64
	ToolInput  int64
	ToolOutput int64
	Agent      int64
	User       int64
}

// Total returns the sum of all estimated context tokens.
func (u UsageBreakdown) Total() int64 {
	return u.System + u.Reasoning + u.ToolInput + u.ToolOutput + u.Agent + u.User
}

// UsageBreakdown estimates tokens per conversation role from the text fields
// in the history. Each image is approximated as a fixed token count in its
// role instead of counting its base64 data, and encrypted reasoning blobs are
// ignored. EntryTypeUserTool entries are counted as tool output.
func (history History) UsageBreakdown() UsageBreakdown {
	var (
		reasoningTokens       int64
		toolInputTokens       int64
		toolOutputTokens      int64
		agentTokens           int64
		userTokens            int64
		userImageTokens       int64
		toolOutputImageTokens int64
	)

	for _, entry := range history.Entries {
		switch entry.Type {
		case EntryTypeUser:
			userTokens += EstimateTokens(entry.Text)
			userImageTokens += int64(len(entry.Images)) * imageTokenEstimate

		case EntryTypeUserTool:
			toolOutputTokens += EstimateTokens(entry.Text)
			toolOutputImageTokens += int64(len(entry.Images)) * imageTokenEstimate

		case EntryTypeAssistant:
			agentTokens += EstimateTokens(entry.Text)

		case EntryTypeReasoning:
			if entry.Reasoning == nil {
				continue
			}
			for _, summary := range entry.Reasoning.Summary {
				reasoningTokens += EstimateTokens(summary)
			}
			for _, content := range entry.Reasoning.Content {
				reasoningTokens += EstimateTokens(content)
			}

		case EntryTypeToolCall:
			if entry.ToolCall == nil {
				continue
			}
			toolInputTokens += EstimateTokens(entry.ToolCall.Arguments)

		case EntryTypeToolResult:
			if entry.ToolResult == nil {
				continue
			}
			toolOutputTokens += EstimateTokens(entry.ToolResult.Output)
		}
	}

	return UsageBreakdown{
		Reasoning:  reasoningTokens,
		ToolInput:  toolInputTokens,
		ToolOutput: toolOutputTokens + toolOutputImageTokens,
		Agent:      agentTokens,
		User:       userTokens + userImageTokens,
	}
}

// EstimateTokens approximates token count at roughly four characters per
// token. For the percentage breakdown only the relative sizes matter.
func EstimateTokens(text string) int64 {
	runes := utf8.RuneCountInString(text)
	if runes <= 0 {
		return 0
	}
	return int64((runes + 3) / 4)
}
