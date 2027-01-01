package admin

import (
	"context"
	"crypto/pbkdf2"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"errors"

	"github.com/jackc/pgx/v5"
)

func verifier(password string, salt []byte) ([]byte, error) {
	return pbkdf2.Key(sha256.New, password, salt, 600000, sha256.Size)
}

func (s *service) authenticate(ctx context.Context, in Credentials) error {
	var salt, stored []byte
	err := s.db.QueryRow(ctx, `
SELECT password_salt,password_digest FROM studio.accounts WHERE login_name=$1`,
		in.Login).Scan(&salt, &stored)
	if errors.Is(err, pgx.ErrNoRows) {
		// Apply the same password verification work for an unknown employee.
		salt = make([]byte, 16)
		rand.Read(salt)
		stored = make([]byte, sha256.Size)
	} else if err != nil {
		return unavailable
	}
	derived, deriveErr := verifier(in.Password, salt)
	if deriveErr != nil {
		return unavailable
	}
	if subtle.ConstantTimeCompare(derived, stored) != 1 || err != nil {
		return denied
	}
	return nil
}

func (s *service) signIn(ctx context.Context, in Credentials, old, token string) (Session, error) {
	if err := s.authenticate(ctx, in); err != nil {
		return Session{}, err
	}
	var data Session
	err := pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `
DELETE FROM studio.sessions WHERE expires_at <= now() OR token_digest=$1`, digest(old))
		if err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `
INSERT INTO studio.sessions (token_digest,login_name,expires_at)
VALUES ($1,$2,now()+$3::interval)`, digest(token), in.Login, sessionDuration)
		if err != nil {
			return err
		}
		data, err = session(ctx, tx, token)
		return err
	})
	if err != nil {
		return Session{}, unavailable
	}
	return data, nil
}

type querier interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}

func session(ctx context.Context, db querier, token string) (Session, error) {
	var data Session
	var assignments []assignment
	err := db.QueryRow(ctx, `
SELECT s.login_name,s.expires_at,(
    SELECT coalesce(json_agg(json_build_object(
        'Collection',a.collection_key,'Role',a.role_key
    ) ORDER BY a.collection_key),'[]')
    FROM studio.assignments a WHERE a.login_name=s.login_name
)
FROM studio.sessions s WHERE s.token_digest=$1 AND s.expires_at>now()`, digest(token)).
		Scan(&data.Login, &data.ExpiresAt, &assignments)
	if errors.Is(err, pgx.ErrNoRows) {
		return Session{}, unauthenticated
	}
	if err != nil {
		return Session{}, unavailable
	}
	data.CSRFToken = csrf(token)
	data.Permissions = permissions(assignments)
	return data, nil
}

func (s *service) revoke(ctx context.Context, token string) error {
	result, err := s.db.Exec(ctx, `
DELETE FROM studio.sessions WHERE token_digest=$1 AND expires_at>now()`, digest(token))
	if err != nil {
		return unavailable
	}
	if result.RowsAffected() != 1 {
		return unauthenticated
	}
	return nil
}
