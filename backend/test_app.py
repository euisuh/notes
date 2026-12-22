"""Unit tests for the notes auth backend. Run: python -m unittest -v (from backend/)."""
import os
import unittest
from unittest import mock

import app as notes_app

ENV = {
    'NOTES_CREDENTIAL': 'me@example.com:correct horse',
    'NOTES_SESSION_SECRET': 'x' * 48,
}


class AuthTests(unittest.TestCase):
    def setUp(self):
        patcher = mock.patch.dict(os.environ, ENV, clear=True)
        patcher.start()
        self.addCleanup(patcher.stop)
        notes_app.failures.clear()
        self.client = notes_app.app.test_client()

    def login(self, id_='me@example.com', pw='correct horse'):
        return self.client.post('/notes/api/auth', json={'id': id_, 'password': pw})

    def test_no_cookie_is_refused(self):
        self.assertEqual(self.client.get('/notes/api/session').status_code, 401)

    def test_wrong_password_is_refused_and_sets_no_cookie(self):
        r = self.login(pw='wrong')
        self.assertEqual(r.status_code, 401)
        self.assertNotIn('Set-Cookie', r.headers)
        self.assertEqual(self.client.get('/notes/api/session').status_code, 401)

    def test_wrong_identifier_is_refused(self):
        self.assertEqual(self.login(id_='other@example.com').status_code, 401)

    def test_non_string_fields_are_refused(self):
        r = self.client.post('/notes/api/auth', json={'id': ['me@example.com'], 'password': 1})
        self.assertEqual(r.status_code, 401)

    def test_valid_login_sets_httponly_cookie_and_session_is_accepted(self):
        r = self.login()
        self.assertEqual(r.status_code, 200)
        cookie = r.headers['Set-Cookie']
        self.assertIn('notes_session=', cookie)
        self.assertIn('HttpOnly', cookie)
        self.assertIn('Secure', cookie)
        self.assertIn('SameSite=Strict', cookie)
        self.assertEqual(self.client.get('/notes/api/session').status_code, 204)

    def test_tampered_cookie_is_refused(self):
        self.login()
        token = self.client.get_cookie('notes_session').value
        self.client.set_cookie('notes_session', token[:-2] + ('AA' if token[-2:] != 'AA' else 'BB'))
        self.assertEqual(self.client.get('/notes/api/session').status_code, 401)

    def test_cookie_signed_with_other_secret_is_refused(self):
        self.login()
        with mock.patch.dict(os.environ, {'NOTES_SESSION_SECRET': 'y' * 48}):
            self.assertEqual(self.client.get('/notes/api/session').status_code, 401)

    def test_password_rotation_revokes_existing_cookie(self):
        self.login()
        with mock.patch.dict(os.environ, {'NOTES_CREDENTIAL': 'me@example.com:new password'}):
            self.assertEqual(self.client.get('/notes/api/session').status_code, 401)
            self.assertEqual(self.login(pw='new password').status_code, 200)
            self.assertEqual(self.client.get('/notes/api/session').status_code, 204)

    def test_unpaired_unicode_surrogate_is_refused(self):
        self.assertEqual(self.login(id_='\ud800').status_code, 401)

    def test_non_object_json_is_refused(self):
        for value in (['text'], 'text', 1, True):
            self.assertEqual(self.client.post('/notes/api/auth', json=value).status_code, 401)

    def test_failure_buckets_are_client_scoped_and_expire(self):
        with mock.patch.object(notes_app, 'monotonic', return_value=100) as clock:
            for _ in range(notes_app.FAILURE_LIMIT):
                self.assertEqual(self.login(pw='wrong').status_code, 401)
            self.assertEqual(self.login().status_code, 429)
            response = self.client.post('/notes/api/auth', json={
                'id': 'me@example.com', 'password': 'correct horse',
            }, headers={'X-Real-IP': '192.0.2.2'})
            self.assertEqual(response.status_code, 200)
            clock.return_value += notes_app.FAILURE_WINDOW
            self.assertEqual(self.login().status_code, 200)

    def test_expired_cookie_is_refused(self):
        self.login()
        with mock.patch.object(notes_app, 'SESSION_MAX_AGE', -1):
            self.assertEqual(self.client.get('/notes/api/session').status_code, 401)

    def test_logout_clears_cookie(self):
        self.login()
        self.client.post('/notes/api/logout')
        self.assertEqual(self.client.get('/notes/api/session').status_code, 401)

    def test_missing_secret_is_misconfigured(self):
        with mock.patch.dict(os.environ, {'NOTES_SESSION_SECRET': ''}):
            self.assertEqual(self.login().status_code, 500)
            self.assertEqual(self.client.get('/notes/api/session').status_code, 401)

    def test_legacy_keyring_credential_fallback(self):
        env = {'KEYRING_CREDENTIAL': 'old@example.com:pw', 'NOTES_SESSION_SECRET': 'x' * 48}
        with mock.patch.dict(os.environ, env, clear=True):
            self.assertEqual(self.login('old@example.com', 'pw').status_code, 200)

    def test_old_keyring_route_is_gone(self):
        r = self.client.post('/keyring/api/auth', json={'id': 'me@example.com', 'password': 'correct horse'})
        self.assertEqual(r.status_code, 404)

    def test_empty_notes_credential_disables_legacy_fallback(self):
        env = {'NOTES_CREDENTIAL': '', 'KEYRING_CREDENTIAL': 'old@example.com:pw'}
        with mock.patch.dict(os.environ, env):
            self.assertEqual(self.login('old@example.com', 'pw').status_code, 500)
            self.assertEqual(self.client.get('/notes/api/session').status_code, 401)


if __name__ == '__main__':
    unittest.main()
