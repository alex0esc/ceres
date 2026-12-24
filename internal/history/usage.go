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
		reasoningRunes        int
		toolInputRunes        int
		toolOutputRunes       int
		agentRunes            int
		userRunes             int
		userImageTokens       int64
		toolOutputImageTokens int64
	)

	for _, entry := range history.Entries {
		switch entry.Type {
		case EntryTypeUser:
			userRunes += utf8.RuneCountInString(entry.Text)
			userImageTokens += int64(len(entry.Images)) * imageTokenEstimate

		case EntryTypeUserTool:
			toolOutputRunes += utf8.RuneCountInString(entry.Text)
			toolOutputImageTokens += int64(len(entry.Images)) * imageTokenEstimate

		case EntryTypeAssistant:
			agentRunes += utf8.RuneCountInString(entry.Text)

		case EntryTypeReasoning:
			if entry.Reasoning == nil {
				continue
			}
			for _, summary := range entry.Reasoning.Summary {
				reasoningRunes += utf8.RuneCountInString(summary)
			}
			for _, content := range entry.Reasoning.Content {
				reasoningRunes += utf8.RuneCountInString(content)
			}

		case EntryTypeToolCall:
			if entry.ToolCall == nil {
				continue
			}
			toolInputRunes += utf8.RuneCountInString(entry.ToolCall.Arguments)

		case EntryTypeToolResult:
			if entry.ToolResult == nil {
				continue
			}
			toolOutputRunes += utf8.RuneCountInString(entry.ToolResult.Output)
		}
	}

	return UsageBreakdown{
		Reasoning:  estimateTokensFromRunes(reasoningRunes),
		ToolInput:  estimateTokensFromRunes(toolInputRunes),
		ToolOutput: estimateTokensFromRunes(toolOutputRunes) + toolOutputImageTokens,
		Agent:      estimateTokensFromRunes(agentRunes),
		User:       estimateTokensFromRunes(userRunes) + userImageTokens,
	}
}

// EstimateTokens approximates the token count of a standalone string such as
// the system prompt or serialized tool definitions.
func EstimateTokens(text string) int64 {
	return estimateTokensFromRunes(utf8.RuneCountInString(text))
}

// estimateTokensFromRunes approximates token count at roughly four characters
// per token. For the percentage breakdown only the relative sizes matter.
func estimateTokensFromRunes(runes int) int64 {
	if runes <= 0 {
		return 0
	}
	return int64((runes + 3) / 4)
}
