package inference

import (
	"github.com/openai/openai-go/v3"
	"github.com/openai/openai-go/v3/option"
)

type Endpoint struct {
	client openai.Client
}

func NewEndpoint(baseURL, apiKey string) *Endpoint {
	return &Endpoint{
		client: openai.NewClient(
			option.WithBaseURL(baseURL),
			option.WithAPIKey(apiKey),
		),
	}
}
