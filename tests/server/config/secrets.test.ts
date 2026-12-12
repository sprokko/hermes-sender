import { describe, expect, it } from 'vitest';
import { KeyringSecretStore, MemorySecretStore, type KeyringEntry } from '../../../src/server/config/secrets.js';
import { secretStoreContract } from './secret-store-contract.js';

// The OS keyring implementation is exercised only by tests/integration/keyring.int.test.ts.
secretStoreContract('MemorySecretStore', () => new MemorySecretStore());

describe('KeyringSecretStore error handling (fake Entry, no OS keyring)', () => {
  const failing = (): KeyringEntry => ({
    getPassword: () => {
      throw new Error('keychain locked');
    },
    setPassword: () => {
      throw new Error('keychain locked');
    },
    deletePassword: () => {
      throw new Error('keychain locked');
    },
  });

  it('rethrows backend errors instead of masking them', async () => {
    const s = new KeyringSecretStore('svc', failing);
    await expect(s.get('k')).rejects.toThrow('keychain locked');
    await expect(s.delete('k')).rejects.toThrow('keychain locked');
    await expect(s.set('k', 'v')).rejects.toThrow('keychain locked');
  });
  it('treats null/false from the backend as a missing entry', async () => {
    const s = new KeyringSecretStore('svc', () => ({
      getPassword: () => null,
      setPassword: () => undefined,
      deletePassword: () => false,
    }));
    expect(await s.get('k')).toBeNull();
    await expect(s.delete('k')).resolves.toBeUndefined();
  });
});

it('reopens the existing hermes-sender credential namespace without migration', async () => {
  const saved = new Map<string, string>();
  const fakeEntry = (service: string, key: string): KeyringEntry => ({
    getPassword: () => saved.get(`${service}:${key}`),
    setPassword: (value) => { saved.set(`${service}:${key}`, value); },
    deletePassword: () => saved.delete(`${service}:${key}`),
  });
  const old = new KeyringSecretStore('hermes-sender', fakeEntry);
  await old.set('jira-token', 'synthetic-jira-token');
  await old.set('mailbox:sender@example.test', 'synthetic-mail-password');
  const updated = new KeyringSecretStore(undefined, fakeEntry);
  expect(await updated.get('jira-token')).toBe('synthetic-jira-token');
  expect(await updated.get('mailbox:sender@example.test')).toBe('synthetic-mail-password');
  expect(saved.size).toBe(2);
});
