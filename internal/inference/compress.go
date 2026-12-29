package inference

import (
	"context"
	"fmt"
	"log/slog"
	"strings"

	"github.com/alex0esc/ceres/internal/corememory"
	"github.com/alex0esc/ceres/internal/history"
	"github.com/openai/openai-go/v3"
	"github.com/openai/openai-go/v3/responses"
)

// CompressHistory compresses older messages in the history when total token count exceeds limits.
// HINT do not execute this at the same time if another AskStream call or CompressHistory call is running
func (client *Client) CompressHistory(ctx context.Context) error {
	client.mutex.Lock()
	entries := append([]history.Entry(nil), client.history.Entries...)
	client.mutex.Unlock()

	totalMessages := len(entries)

	// Return early if there are not enough messages to trigger compression
	if totalMessages <= client.NumMessagesToKeep {
		return nil
	}

	client.mutex.Lock()
	if client.cancelActiveRun == nil {

		runCtx, cancel := context.WithCancel(ctx)
		ctx = runCtx
		defer cancel()

		client.cancelActiveRun = cancel

		defer func() {
			client.mutex.Lock()
			client.cancelActiveRun = nil
			client.mutex.Unlock()
		}()
	}
	client.mutex.Unlock()

	client.mutex.Lock()
	client.isCompressing = true
	client.mutex.Unlock()
	defer func() {
		client.mutex.Lock()
		client.isCompressing = false
		client.mutex.Unlock()
	}()

	cutoff := totalMessages - client.NumMessagesToKeep
	// Never split a tool call from its result: move the boundary back until
	// the kept suffix starts with a normal entry (user, assistant or reasoning).
	for cutoff > 0 {
		t := entries[cutoff].Type
		if t != history.EntryTypeToolCall && t != history.EntryTypeToolResult {
			break
		}
		cutoff--
	}
	if cutoff <= 0 {
		return nil
	}
	toCompress := entries[:cutoff]
	toKeep := entries[cutoff:]

	if client.CompressionPrompt == "" {
		return fmt.Errorf("There is no compression promt given for the client with model %s", client.modelName)
	}

	// 1. Only the older entries are summarized; the recent ones are kept verbatim
	// and re-appended afterwards, so they are not sent to the model here.
	inputItems := entriesToItems(toCompress)
	promptMsg := responses.ResponseInputItemParamOfMessage(client.CompressionPrompt, responses.EasyInputMessageRoleUser)
	promptMsg.OfMessage.Type = "message"
	inputItems = append(inputItems, promptMsg)

	// 2. Loop with tools left enabled. If the model tries to call a tool, echo the
	// call back and reject it via a function_call_output error so it retries with
	// plain text. The first turn that contains no tool call is the summary.
	var summary string
	for i := 0; i < client.MaxToolIterations; i++ {
		resp, err := client.endpoint.client.Responses.New(ctx, responses.ResponseNewParams{
			Model:        client.modelName,
			Instructions: openai.String(client.effectiveSystemPrompt()),
			Input: responses.ResponseNewParamsInputUnion{
				OfInputItemList: inputItems,
			},
			Reasoning: responses.ReasoningParam{
				Effort: client.ReasoningEffort,
			},
			Tools: client.toolParams,
		},
			client.requestOpts()...,
		)
		if err != nil {
			return fmt.Errorf("failed to compress history: %w", err)
		}

		var summaryBuilder strings.Builder
		toolCallFound := false
		for _, item := range resp.Output {
			switch v := item.AsAny().(type) {
			case responses.ResponseFunctionToolCall:
				toolCallFound = true
				inputItems = append(inputItems,
					responses.ResponseInputItemParamOfFunctionCall(v.Arguments, v.CallID, v.Name),
					responses.ResponseInputItemParamOfFunctionCallOutput(v.CallID,
						`{"error":"tool calls are disabled during compression; output the summary text now"}`),
				)
			case responses.ResponseOutputMessage:
				for _, part := range v.Content {
					if t, ok := part.AsAny().(responses.ResponseOutputText); ok {
						summaryBuilder.WriteString(t.Text)
					}
				}
			}
		}

		if !toolCallFound {
			summary = summaryBuilder.String()
			break
		}
	}

	if summary == "" {
		return fmt.Errorf("compression yielded an empty summary")
	}

	// 4. Rebuild chat history: [summary turn] + [unmodified recent messages]
	newHistory := make([]history.Entry, 0, 1+len(toKeep))

	newHistory = append(newHistory, history.Entry{Type: history.EntryTypeUser, Text: summary})
	newHistory = append(newHistory, toKeep...)

	// Compression reloads the chat, so also pick up the latest core memory
	// from the database. Load it before taking the client lock.
	var coreContent string
	var coreErr error
	if client.AgentName != "" {
		coreContent, coreErr = corememory.Load(ctx, client.AgentName)
		if coreErr != nil {
			slog.Warn("failed to reload core memory after compression", "agent", client.AgentName, "error", coreErr)
		}
	}

	// Replace the history and tell consumers to reload in one critical section.
	// TotalTokens (now part of the history) resets to 0 and is set again by the
	// next response's usage.
	client.mutex.Lock()
	client.history = history.History{Entries: newHistory}
	if client.AgentName != "" && coreErr == nil {
		client.coreMemory = coreContent
	}
	client.publishLocked(history.Token{Type: history.TokenTypeResetChat})
	client.mutex.Unlock()
	return nil
}

func (client *Client) IsCompressing() bool {
	client.mutex.Lock()
	compressing := client.isCompressing
	client.mutex.Unlock()
	return compressing
}

// CompressionLimit returns the token count at which the chat is compressed.
func (client *Client) CompressionLimit() int64 {
	client.mutex.Lock()
	limit := client.CompressionThreshold
	client.mutex.Unlock()
	return limit
}
