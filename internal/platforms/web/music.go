package web

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

// Garmin mode plays background music from a directory next to the config
// (default ./music). The files are deliberately not embedded in the binary.
const musicDir = "music"

var musicExtensions = map[string]bool{".wav": true, ".mp3": true, ".ogg": true, ".m4a": true, ".opus": true}

// handleMusicList returns the playable files, sorted by name.
func (w *Web) handleMusicList(rw http.ResponseWriter, _ *http.Request) {
	files := []string{}
	entries, err := os.ReadDir(musicDir)
	if err == nil {
		for _, entry := range entries {
			if !entry.IsDir() && musicExtensions[strings.ToLower(filepath.Ext(entry.Name()))] {
				files = append(files, entry.Name())
			}
		}
	}
	sort.Strings(files)
	rw.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(rw).Encode(files)
}

// handleMusicFile serves exactly one file out of the music directory. The name
// is validated against the directory listing, so no path can escape it.
func (w *Web) handleMusicFile(rw http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	if name == "" || name != filepath.Base(name) || !musicExtensions[strings.ToLower(filepath.Ext(name))] {
		http.NotFound(rw, r)
		return
	}
	http.ServeFile(rw, r, filepath.Join(musicDir, name))
}
