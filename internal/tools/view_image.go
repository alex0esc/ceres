package tools

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"mime"
	"net/http"
	"path/filepath"
	"strings"

	"github.com/alex0esc/ceres/internal/task"
	"github.com/alex0esc/ceres/pkg/config"
	"github.com/alex0esc/ceres/pkg/handles"
	"github.com/alex0esc/ceres/pkg/tool"
)

// ViewImageTool reads images from the sandbox container and appends them
// to the agent's chat history as base64-encoded images in one user entry.
type ViewImageTool struct{}

// NewViewImageTool constructs a ViewImageTool. The maximum image size is
// configured per agent and read in the handler.
func NewViewImageTool() ViewImageTool {
	return ViewImageTool{}
}

func (ViewImageTool) Name() string {
	return "view_image"
}

func (ViewImageTool) Description() string {
	return "Reads one or more images from the sandbox container and appends them as a user prompt in the chat history. " +
		"The paths may be absolute or relative to the sandbox working directory. A maximum image size applies per image configured by the user. " +
		"Use this tool to inspect images in the sandbox to see if your code is working correctly or to extract data from documents. " +
		"Every image you view with this tool is also visible to the user in the chat, so you can also use it to present images to the user."
}

func (ViewImageTool) Parameters() map[string]any {
	return map[string]any{
		"type": "object",
		"properties": map[string]any{
			"paths": map[string]any{
				"type":        "array",
				"items":       map[string]any{"type": "string"},
				"description": "A list of absolute or working-directory-relative paths of the images inside the sandbox container.",
			},
		},
		"required":             []string{"paths"},
		"additionalProperties": false,
	}
}

func (ViewImageTool) Handler() tool.ToolHandler {
	return func(ctx context.Context, argumentsJSON string, handle handles.AgentHandle) (string, error) {
		var args struct {
			Paths []string `json:"paths"`
		}

		if err := json.Unmarshal([]byte(argumentsJSON), &args); err != nil {
			return "", fmt.Errorf("view_image: invalid arguments: %w", err)
		}
		if len(args.Paths) == 0 {
			return "", fmt.Errorf("view_image: paths must not be empty")
		}

		var defSize int64 = 8192
		maxSize := config.ReadEntry(handle.Config(), "tool_settings.view_image.max_size_kb", defSize) * 1024

		imageInputs := make([]task.ImageInput, 0, len(args.Paths))
		for _, imagePath := range args.Paths {
			if strings.TrimSpace(imagePath) == "" {
				return "", fmt.Errorf("view_image: path must not be empty")
			}

			var buf bytes.Buffer
			readCtx, cancel := context.WithTimeout(ctx, sandboxOpTimeout+2*killAfterBuffer)
			_, err := streamFileFromContainer(readCtx, handle.SandboxContainer(), imagePath, &buf, maxSize)
			cancel()
			if err != nil {
				return "", fmt.Errorf("view_image: %w", err)
			}
			imageData := buf.Bytes()

			mimeType := DetectImageMimeType(imagePath, imageData)
			if mimeType == "" {
				return "", fmt.Errorf(
					"view_image: could not determine a supported image MIME type for %q",
					imagePath,
				)
			}

			imageInputs = append(imageInputs, task.ImageInput{
				MimeType:    mimeType,
				Base64Image: base64.StdEncoding.EncodeToString(imageData),
				Filename:    filepath.Base(imagePath),
			})
		}

		// Append all images in one user entry, like file_attach does for files.
		handle.ClientHandle().AppendUserToolPrompt(task.Prompt{Images: imageInputs})

		// filename, mime_type and appended_by_tool are already visible to the
		// model through the user message that was just appended, so the result
		// only confirms the outcome, matching file_attach.
		return marshalResult("view_image", map[string]any{
			"status": "ok",
			"count":  len(imageInputs),
		})
	}
}

func DetectImageMimeType(path string, data []byte) string {
	detected := http.DetectContentType(data)
	if strings.HasPrefix(detected, "image/") {
		return detected
	}

	ext := strings.ToLower(filepath.Ext(path))
	if ext != "" {
		if mimeType := mime.TypeByExtension(ext); strings.HasPrefix(mimeType, "image/") {
			return mimeType
		}

		switch ext {
		case ".jpg", ".jpeg":
			return "image/jpeg"
		case ".png":
			return "image/png"
		case ".gif":
			return "image/gif"
		case ".webp":
			return "image/webp"
		case ".bmp":
			return "image/bmp"
		case ".tif", ".tiff":
			return "image/tiff"
		}
	}

	return ""
}
