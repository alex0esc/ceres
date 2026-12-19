package commands

import (
	"encoding/json"
	"fmt"
	"math"
	"strconv"
	"strings"

	"github.com/alex0esc/ceres/pkg/command"
	"github.com/alex0esc/ceres/pkg/handles"
)

type usageReport struct {
	CurrentTokens        int64          `json:"current_tokens"`
	CompressionThreshold int64          `json:"compression_threshold"`
	ThresholdUsage       float64        `json:"threshold_usage"`
	EstimatedTokens      int64          `json:"estimated_tokens"`
	Breakdown            usageBreakdown `json:"breakdown"`
}

type usageBreakdown struct {
	SystemPrompt   usageShare `json:"system_prompt"`
	Reasoning      usageShare `json:"reasoning"`
	ToolCallInput  usageShare `json:"tool_call_input"`
	ToolCallOutput usageShare `json:"tool_call_output"`
	AgentOutput    usageShare `json:"agent_output"`
	UserPrompting  usageShare `json:"user_prompting"`
}

type usageShare struct {
	Tokens  int64   `json:"tokens"`
	Percent float64 `json:"percent"`
}

func NewUsageCommand() command.Command {
	return command.Command{
		Name:        "usage",
		Description: "Show token usage and context composition (/usage json for raw JSON).",
		Handler:     handleUsage,
	}
}

func handleUsage(agnt handles.AgentHandle, args []string) string {
	if len(args) > 1 || (len(args) == 1 && !strings.EqualFold(args[0], "json")) {
		return "Usage: /usage [json]"
	}

	report := buildUsageReport(agnt)
	if len(args) == 1 {
		data, err := json.Marshal(report)
		if err != nil {
			return fmt.Sprintf("Failed to encode usage: %v", err)
		}
		return string(data)
	}
	return formatUsageMarkdown(report)
}

func buildUsageReport(agnt handles.AgentHandle) usageReport {
	client := agnt.ClientHandle()
	totalTokens := client.TotalTokens()
	threshold := client.CompressionLimit()
	breakdown := client.UsageBreakdown()
	estimatedTotal := breakdown.Total()

	return usageReport{
		CurrentTokens:        totalTokens,
		CompressionThreshold: threshold,
		ThresholdUsage:       usagePercent(totalTokens, threshold),
		EstimatedTokens:      estimatedTotal,
		Breakdown: usageBreakdown{
			SystemPrompt:   newUsageShare(breakdown.System, estimatedTotal),
			Reasoning:      newUsageShare(breakdown.Reasoning, estimatedTotal),
			ToolCallInput:  newUsageShare(breakdown.ToolInput, estimatedTotal),
			ToolCallOutput: newUsageShare(breakdown.ToolOutput, estimatedTotal),
			AgentOutput:    newUsageShare(breakdown.Agent, estimatedTotal),
			UserPrompting:  newUsageShare(breakdown.User, estimatedTotal),
		},
	}
}

func newUsageShare(tokens, total int64) usageShare {
	return usageShare{
		Tokens:  tokens,
		Percent: usagePercent(tokens, total),
	}
}

func formatUsageMarkdown(report usageReport) string {
	var b strings.Builder
	b.WriteString("## Usage\n\n")
	fmt.Fprintf(&b, "- **Current context tokens:** %s\n", formatUsageInt(report.CurrentTokens))
	fmt.Fprintf(&b, "- **Compression threshold:** %s\n", formatUsageThreshold(report.CompressionThreshold))
	fmt.Fprintf(&b, "- **Threshold usage:** %.1f%%\n", report.ThresholdUsage)
	fmt.Fprintf(&b, "- **Estimated context tokens:** %s\n\n", formatUsageInt(report.EstimatedTokens))

	b.WriteString("### Context Breakdown\n\n")
	b.WriteString("*Text is estimated at ~4 characters/token, images at 1000 tokens each, and the system prompt includes tool definitions.*\n\n")
	b.WriteString("| Category | Estimated tokens | Share |\n")
	b.WriteString("| --- | ---: | ---: |\n")
	writeUsageRow(&b, "System prompt", report.Breakdown.SystemPrompt)
	writeUsageRow(&b, "Reasoning", report.Breakdown.Reasoning)
	writeUsageRow(&b, "Tool call input", report.Breakdown.ToolCallInput)
	writeUsageRow(&b, "Tool call output", report.Breakdown.ToolCallOutput)
	writeUsageRow(&b, "Agent output", report.Breakdown.AgentOutput)
	writeUsageRow(&b, "User prompting", report.Breakdown.UserPrompting)
	fmt.Fprintf(&b, "| **Total** | **%s** | **100.0%%** |\n", formatUsageInt(report.EstimatedTokens))

	return b.String()
}

func writeUsageRow(b *strings.Builder, label string, share usageShare) {
	fmt.Fprintf(b, "| %s | %s | %.1f%% |\n",
		label, formatUsageInt(share.Tokens), share.Percent)
}

func usagePercent(part, total int64) float64 {
	if total <= 0 {
		return 0
	}
	percent := float64(part) * 100 / float64(total)
	return math.Round(percent*10) / 10
}

func formatUsageThreshold(tokens int64) string {
	if tokens <= 0 {
		return "0k"
	}
	if tokens%1000 == 0 {
		return strconv.FormatInt(tokens/1000, 10) + "k"
	}
	return fmt.Sprintf("%.1fk", float64(tokens)/1000)
}

func formatUsageInt(n int64) string {
	s := strconv.FormatInt(n, 10)
	if len(s) <= 3 {
		return s
	}
	neg := strings.HasPrefix(s, "-")
	if neg {
		s = s[1:]
	}

	var b strings.Builder
	if neg {
		b.WriteByte('-')
	}
	for i := 0; i < len(s); i++ {
		if i > 0 && (len(s)-i)%3 == 0 {
			b.WriteByte(',')
		}
		b.WriteByte(s[i])
	}
	return b.String()
}
