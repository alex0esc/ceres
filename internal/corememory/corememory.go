// Package corememory stores the small, token-budgeted core memory of an agent.
//
// The memory is a key-value table in the agent's persistent_data.db, separate
// from the memory_sql database, so the agent's arbitrary SQL statements cannot
// modify or drop it. It is loaded into the client at startup and whenever a
// chat is reloaded (clear or compression), keeping the system prompt stable
// within a chat for KV-cache efficiency.
package corememory

import (
	"context"
	"database/sql"
	"fmt"
	"strings"
	"sync"
	"time"
	"unicode"

	"github.com/alex0esc/ceres/internal/agentdb"
	"github.com/alex0esc/ceres/internal/history"
)

const opTimeout = 5 * time.Second

const schema = `
CREATE TABLE IF NOT EXISTS core_memory (
	key        TEXT PRIMARY KEY,
	value      TEXT NOT NULL,
	updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);`

const (
	selectAllSQL = `SELECT key, value FROM core_memory ORDER BY key`
	upsertSQL    = `
INSERT INTO core_memory (key, value, updated_at)
VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
ON CONFLICT(key) DO UPDATE SET
	value = excluded.value,
	updated_at = excluded.updated_at`
	deleteSQL = `DELETE FROM core_memory WHERE key = ?`
)

type entry struct {
	Key   string
	Value string
}

var (
	// dbMu serializes all core-memory database operations. Set holds it across
	// loading the table, applying the entry, validating the shared budget and
	// saving, so concurrent updates cannot overwrite each other (lost updates).
	dbMu        sync.Mutex
	initialized = make(map[string]bool)
)

// dbHandleLocked returns the agent's shared persistent handle and makes sure
// the core_memory table exists. The caller must hold dbMu.
func dbHandleLocked(agentName string) (*sql.DB, error) {
	dbs, err := agentdb.Open(agentName)
	if err != nil {
		return nil, fmt.Errorf("corememory: failed to open agent database: %w", err)
	}

	if initialized[agentName] {
		return dbs.Persistent, nil
	}

	ctx, cancel := context.WithTimeout(context.Background(), opTimeout)
	defer cancel()
	if _, err := dbs.Persistent.ExecContext(ctx, schema); err != nil {
		return nil, fmt.Errorf("corememory: failed to initialise schema: %w", err)
	}
	initialized[agentName] = true
	return dbs.Persistent, nil
}

func loadEntries(ctx context.Context, db *sql.DB) ([]entry, error) {
	rows, err := db.QueryContext(ctx, selectAllSQL)
	if err != nil {
		return nil, fmt.Errorf("corememory: failed to load memory: %w", err)
	}
	defer rows.Close()

	var entries []entry
	for rows.Next() {
		var e entry
		if err := rows.Scan(&e.Key, &e.Value); err != nil {
			return nil, fmt.Errorf("corememory: failed to read memory entry: %w", err)
		}
		entries = append(entries, e)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("corememory: failed to load memory: %w", err)
	}
	return entries, nil
}

// tokenCount returns the combined token budget usage of all keys and values,
// plus a flat 2 tokens per entry to account for list formatting.
func tokenCount(entries []entry) int64 {
	var total int64
	for _, e := range entries {
		total += history.EstimateTokens(e.Key) + history.EstimateTokens(e.Value) + 2
	}
	return total
}

// format renders entries as a clean bullet list ("- key: value"), already
// ordered by key. Continuation lines of multi-line values are indented so the
// bullet structure stays intact.
func format(entries []entry) string {
	if len(entries) == 0 {
		return ""
	}
	var b strings.Builder
	for i, e := range entries {
		if i > 0 {
			b.WriteByte('\n')
		}
		value := strings.ReplaceAll(e.Value, "\r\n", "\n")
		value = strings.ReplaceAll(value, "\r", "\n")
		value = strings.ReplaceAll(value, "\n", "\n  ")
		b.WriteString("- ")
		b.WriteString(e.Key)
		b.WriteString(": ")
		b.WriteString(value)
	}
	return b.String()
}

// Load returns the agent's current core memory formatted as a bullet list of
// "key: value" entries, sorted by key. An agent without entries yields an empty
// string.
func Load(ctx context.Context, agentName string) (string, error) {
	if strings.TrimSpace(agentName) == "" {
		return "", fmt.Errorf("corememory: agent name must not be empty")
	}

	dbMu.Lock()
	defer dbMu.Unlock()

	db, err := dbHandleLocked(agentName)
	if err != nil {
		return "", err
	}

	ctx, cancel := context.WithTimeout(ctx, opTimeout)
	defer cancel()

	entries, err := loadEntries(ctx, db)
	if err != nil {
		return "", err
	}
	return format(entries), nil
}

// SetError describes a model-correctable update failure (invalid key or over
// budget). Tokens is the token count of the unchanged stored memory;
// WouldTokens is the token count the memory would have if the update had been
// applied (equal to Tokens when the key is invalid).
type SetError struct {
	Reason      string
	Tokens      int64
	WouldTokens int64
}

func (e *SetError) Error() string {
	return e.Reason
}

// SetResult holds the memory's token counts before and after a successful Set.
type SetResult struct {
	Tokens         int64
	PreviousTokens int64
}

// Set atomically sets one key-value entry, replacing any existing value for
// that key. An empty value deletes the entry. The combined token count of all
// keys and values must stay within maxTokens; rejected updates leave the stored
// memory unchanged.
func Set(ctx context.Context, agentName, key, value string, maxTokens int64) (SetResult, error) {
	if strings.TrimSpace(agentName) == "" {
		return SetResult{}, fmt.Errorf("corememory: agent name must not be empty")
	}
	if maxTokens <= 0 {
		return SetResult{}, fmt.Errorf("corememory: max_tokens must be positive")
	}

	value = strings.TrimSpace(value)

	dbMu.Lock()
	defer dbMu.Unlock()

	db, err := dbHandleLocked(agentName)
	if err != nil {
		return SetResult{}, err
	}

	ctx, cancel := context.WithTimeout(ctx, opTimeout)
	defer cancel()

	entries, err := loadEntries(ctx, db)
	if err != nil {
		return SetResult{}, err
	}
	currentTokens := tokenCount(entries)

	if key == "" {
		return SetResult{}, &SetError{
			Reason:      "key must not be empty",
			Tokens:      currentTokens,
			WouldTokens: currentTokens,
		}
	}
	if strings.IndexFunc(key, unicode.IsSpace) >= 0 {
		return SetResult{}, &SetError{
			Reason:      "key must not contain whitespace (e.g. use script_list)",
			Tokens:      currentTokens,
			WouldTokens: currentTokens,
		}
	}

	updated := make([]entry, 0, len(entries)+1)
	found := false
	for _, e := range entries {
		if e.Key != key {
			updated = append(updated, e)
			continue
		}
		found = true
		if value != "" {
			updated = append(updated, entry{Key: key, Value: value})
		}
	}
	if !found && value != "" {
		updated = append(updated, entry{Key: key, Value: value})
	}

	tokens := tokenCount(updated)
	if tokens > maxTokens {
		return SetResult{}, &SetError{
			Reason: fmt.Sprintf(
				"update would use %d tokens, exceeding the configured budget of %d tokens",
				tokens, maxTokens,
			),
			Tokens:      currentTokens,
			WouldTokens: tokens,
		}
	}

	if value == "" {
		if _, err := db.ExecContext(ctx, deleteSQL, key); err != nil {
			return SetResult{}, fmt.Errorf("corememory: failed to delete memory entry: %w", err)
		}
	} else {
		if _, err := db.ExecContext(ctx, upsertSQL, key, value); err != nil {
			return SetResult{}, fmt.Errorf("corememory: failed to save memory entry: %w", err)
		}
	}
	return SetResult{Tokens: tokens, PreviousTokens: currentTokens}, nil
}

// AppendToSystemPrompt appends a non-empty core memory to the base system
// prompt in a clearly delimited block.
func AppendToSystemPrompt(systemPrompt, core string) string {
	core = strings.TrimSpace(core)
	if core == "" {
		return systemPrompt
	}
	block := "<core_memory>\n" + core + "\n</core_memory>"
	if strings.TrimSpace(systemPrompt) == "" {
		return block
	}
	return strings.TrimRight(systemPrompt, "\n") + "\n\n" + block
}
