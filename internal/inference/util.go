package inference

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"sort"
	"strings"

	"github.com/alex0esc/ceres/internal/corememory"
	"github.com/alex0esc/ceres/internal/history"
	"github.com/alex0esc/ceres/internal/task"
	"github.com/alex0esc/ceres/pkg/tool"
	"github.com/openai/openai-go/v3"
	"github.com/openai/openai-go/v3/option"
	"github.com/openai/openai-go/v3/packages/param"
	"github.com/openai/openai-go/v3/responses"
	"github.com/openai/openai-go/v3/shared/constant"
)

// RegisterTool adds a callable tool to the client.
func (client *Client) RegisterTool(t tool.Tool) {
	client.tools[t.Name()] = t
	tp := responses.ToolParamOfFunction(t.Name(), t.Parameters(), true) // strict mode
	tp.OfFunction.Description = openai.String(t.Description())
	client.toolParams = append(client.toolParams, tp)

	// Keep toolParams sorted alphabetically by name
	sort.Slice(client.toolParams, func(i, j int) bool {
		return client.toolParams[i].OfFunction.Name < client.toolParams[j].OfFunction.Name
	})
}

// resets the chat history of the client
func (client *Client) ReplaceHistory(hist history.History) {
	client.mutex.Lock()
	client.history = hist
	client.pendingUserToolEntries = nil
	client.publishLocked(history.Token{Type: history.TokenTypeResetChat})
	client.mutex.Unlock()
}

// ReloadCoreMemory loads the persisted core memory and applies it to the
// system prompt for subsequent requests. It is called at startup and when the
// chat is reloaded (clear or compression), not after individual tool edits.
func (client *Client) ReloadCoreMemory(ctx context.Context) error {
	name := strings.TrimSpace(client.AgentName)
	if name == "" {
		return nil
	}
	content, err := corememory.Load(ctx, name)
	if err != nil {
		return err
	}
	client.mutex.Lock()
	client.coreMemory = content
	client.mutex.Unlock()
	return nil
}

// effectiveSystemPromptLocked returns the base system prompt with the cached
// core memory appended. The caller must hold client.mutex.
func (client *Client) effectiveSystemPromptLocked() string {
	return corememory.AppendToSystemPrompt(client.SystemPrompt, client.coreMemory)
}

// effectiveSystemPrompt returns the base system prompt with the cached core
// memory appended. It takes the current snapshot for one request.
func (client *Client) effectiveSystemPrompt() string {
	client.mutex.Lock()
	defer client.mutex.Unlock()
	return client.effectiveSystemPromptLocked()
}

// interrupts the client while streaming and tells the modell
func (client *Client) Interrupt() {
	client.mutex.Lock()
	defer client.mutex.Unlock()
	if client.cancelActiveRun != nil {
		client.cancelActiveRun()
		client.cancelActiveRun = nil
	}
}

// TotalTokens returns the current token usage of the history.
func (c *Client) TotalTokens() int64 {
	c.mutex.Lock()
	defer c.mutex.Unlock()
	return c.history.TotalTokens
}

func generateReasoningID() string {
	b := make([]byte, 16)
	if _, err := rand.Read(b); err != nil {
		return "rs_fallback"
	}
	return "rs_" + hex.EncodeToString(b)
}

// appends a user prompt (text and/or images) to the history as a single entry
func (client *Client) AppendUserPrompt(prompt task.Prompt) {
	client.appendUserPrompt(prompt, history.EntryTypeUser)
}

// AppendUserToolPrompt queues a user-role entry injected by a tool (e.g.
// view_image/file_attach images/files). It is sent and rendered like a normal
// user entry, but counted as tool output in usage and skipped by Undo. The
// entry is pushed into the history only after all tool results of the current
// response, so no user message sits between a tool call and its output.
func (client *Client) AppendUserToolPrompt(prompt task.Prompt) {
	entry := newUserPromptEntry(prompt, history.EntryTypeUserTool)
	client.mutex.Lock()
	client.pendingUserToolEntries = append(client.pendingUserToolEntries, entry)
	client.mutex.Unlock()
}

func (client *Client) pendingUserToolCount() int {
	client.mutex.Lock()
	defer client.mutex.Unlock()
	return len(client.pendingUserToolEntries)
}

func (client *Client) discardPendingUserToolEntriesSince(count int) {
	client.mutex.Lock()
	defer client.mutex.Unlock()
	if count < len(client.pendingUserToolEntries) {
		client.pendingUserToolEntries = client.pendingUserToolEntries[:count]
	}
}

// flushPendingUserToolEntries pushes all queued tool user entries into the
// history and fullAnswer and publishes them in order.
func (client *Client) flushPendingUserToolEntries() {
	client.mutex.Lock()
	entries := client.pendingUserToolEntries
	client.pendingUserToolEntries = nil
	for _, entry := range entries {
		client.pushUserPromptEntryLocked(entry)
	}
	client.mutex.Unlock()
}

func newUserPromptEntry(prompt task.Prompt, entryType history.EntryType) history.Entry {
	entry := history.Entry{Type: entryType, Text: prompt.Text}

	for _, img := range prompt.Images {
		mimeType := img.MimeType
		if mimeType == "" {
			mimeType = "image/png"
		}
		entry.Images = append(entry.Images, history.Image{
			Base64:   img.Base64Image,
			MimeType: mimeType,
			Detail:   string(responses.ResponseInputImageDetailAuto),
			Filename: img.Filename,
		})
	}
	for _, file := range prompt.Files {
		entry.Files = append(entry.Files, history.File{
			Token:    file.Token,
			Filename: file.Filename,
			Size:     file.Size,
		})
	}
	return entry
}

func (client *Client) appendUserPrompt(prompt task.Prompt, entryType history.EntryType) {
	entry := newUserPromptEntry(prompt, entryType)
	client.mutex.Lock()
	client.pushUserPromptEntryLocked(entry)
	client.mutex.Unlock()
}

func (client *Client) pushUserPromptEntryLocked(entry history.Entry) {
	client.history.Push(entry)
	client.fullAnswer.Push(entry)
	client.publishLocked(history.Token{
		Type:   entry.Type,
		Text:   entry.Text,
		Images: append([]history.Image(nil), entry.Images...),
		Files:  append([]history.File(nil), entry.Files...),
	})
	client.publishLocked(history.Token{Type: history.TokenTypeEndOfSequence})
}

// entriesToItems converts history entries back into OpenAI input items,
// preserving order and every field required to replay the conversation.
func entriesToItems(entries []history.Entry) []responses.ResponseInputItemUnionParam {
	items := make([]responses.ResponseInputItemUnionParam, 0, len(entries))

	for _, e := range entries {
		switch e.Type {
		case history.EntryTypeUser, history.EntryTypeUserTool:
			items = append(items, userEntryToItem(e))

		case history.EntryTypeAssistant:
			msg := responses.ResponseInputItemParamOfMessage(e.Text, responses.EasyInputMessageRoleAssistant)
			msg.OfMessage.Type = "message"
			items = append(items, msg)

		case history.EntryTypeReasoning:
			if e.Reasoning == nil {
				continue
			}
			items = append(items, reasoningEntryToItem(e.Reasoning))

		case history.EntryTypeToolCall:
			if e.ToolCall == nil {
				continue
			}
			items = append(items, responses.ResponseInputItemParamOfFunctionCall(
				e.ToolCall.Arguments, e.ToolCall.CallID, e.ToolCall.Name))

		case history.EntryTypeToolResult:
			if e.ToolResult == nil {
				continue
			}
			items = append(items, responses.ResponseInputItemParamOfFunctionCallOutput(
				e.ToolResult.CallID, e.ToolResult.Output))
		}
	}

	return items
}

func userEntryToItem(e history.Entry) responses.ResponseInputItemUnionParam {
	content := responses.ResponseInputMessageContentListParam{}
	appendedByTool := e.Type == history.EntryTypeUserTool

	for _, img := range e.Images {
		if img.Filename != "" {
			meta, err := json.Marshal(struct {
				Filename       string `json:"filename"`
				MimeType       string `json:"mime_type"`
				AppendedByTool bool   `json:"appended_by_tool"`
			}{Filename: img.Filename, MimeType: img.MimeType, AppendedByTool: appendedByTool})
			if err == nil {
				content = append(content, responses.ResponseInputContentParamOfInputText(string(meta)))
			}
		}
		dataURL := fmt.Sprintf("data:%s;base64,%s", img.MimeType, img.Base64)
		detail := responses.ResponseInputImageDetailAuto
		if img.Detail != "" {
			detail = responses.ResponseInputImageDetail(img.Detail)
		}
		content = append(content, responses.ResponseInputContentUnionParam{
			OfInputImage: &responses.ResponseInputImageParam{
				Detail:   detail,
				ImageURL: openai.String(dataURL),
			},
		})
	}

	// Files ride along in the same user item as images and text, one JSON
	// object per file so the model sees token, filename, size and whether the
	// entry was appended by a tool or by the user.
	for _, file := range e.Files {
		data, err := json.Marshal(struct {
			Token          string `json:"token"`
			Filename       string `json:"filename"`
			Size           int64  `json:"size"`
			AppendedByTool bool   `json:"appended_by_tool"`
		}{
			Token:          file.Token,
			Filename:       file.Filename,
			Size:           file.Size,
			AppendedByTool: appendedByTool,
		})
		if err != nil {
			continue
		}
		content = append(content, responses.ResponseInputContentParamOfInputText(string(data)))
	}

	if e.Text != "" {
		content = append(content, responses.ResponseInputContentParamOfInputText(e.Text))
	}

	msg := responses.ResponseInputItemParamOfMessage(content, responses.EasyInputMessageRoleUser)
	msg.OfMessage.Type = "message"
	return msg
}

func reasoningEntryToItem(r *history.Reasoning) responses.ResponseInputItemUnionParam {
	p := responses.ResponseReasoningItemParam{
		ID:      r.ID,
		Type:    constant.ValueOf[constant.Reasoning](),
		Summary: []responses.ResponseReasoningItemSummaryParam{},
	}
	if r.EncryptedContent != "" {
		p.EncryptedContent = param.NewOpt(r.EncryptedContent)
	}
	for _, s := range r.Summary {
		p.Summary = append(p.Summary, responses.ResponseReasoningItemSummaryParam{Text: s})
	}
	for _, c := range r.Content {
		p.Content = append(p.Content, responses.ResponseReasoningItemContentParam{Text: c})
	}
	return responses.ResponseInputItemUnionParam{OfReasoning: &p}
}

// returns request opts for ask stream and compress
func (client *Client) requestOpts() []option.RequestOption {
	opts := make([]option.RequestOption, 0, len(client.ExtraBody))
	for k, v := range client.ExtraBody {
		opts = append(opts, option.WithJSONSet(k, v))
	}
	return opts
}
