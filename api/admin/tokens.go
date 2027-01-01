package admin

import (
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"sync"
	"time"
)

func digest(token string) []byte {
	sum := sha256.Sum256([]byte(token))
	return sum[:]
}

func csrf(token string) string {
	return base64.RawURLEncoding.EncodeToString(digest("csrf:" + token))
}

// A bounded ring permits atomic single use without keeping raw cookie values.
// Restarting the process only invalidates pending login challenges.
type challenges struct {
	mu    sync.Mutex
	next  int
	slots [4096]challenge
}

type challenge struct {
	hash  [sha256.Size]byte
	until time.Time
}

func (c *challenges) issue(raw string) string {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.slots[c.next] = challenge{sha256.Sum256([]byte(raw)), time.Now().Add(challengeDuration)}
	c.next = (c.next + 1) % len(c.slots)
	return csrf(raw)
}

func (c *challenges) consume(raw, token string) bool {
	if subtle.ConstantTimeCompare([]byte(csrf(raw)), []byte(token)) != 1 {
		return false
	}
	hash := sha256.Sum256([]byte(raw))
	c.mu.Lock()
	defer c.mu.Unlock()
	for i := range c.slots {
		slot := &c.slots[i]
		if slot.hash == hash && time.Now().Before(slot.until) {
			*slot = challenge{}
			return true
		}
	}
	return false
}
