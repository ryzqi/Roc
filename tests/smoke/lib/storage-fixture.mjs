import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmdirSync } from 'node:fs';
import { join } from 'node:path';

/** Explicit, harness-only storage. The key lives in the controller/main processes, never on disk. */
export function createSmokeStorageFixture(env = process.env) {
  const enabled = env.ROC_SMOKE_EPHEMERAL_STORAGE === '1';
  const key = enabled ? randomBytes(32).toString('base64') : null;
  const fixture = {
    mode: enabled ? 'ephemeral-aes-gcm-fixture' : 'system-keychain',
    async launch(electron, options, dataRoot) {
      if (!enabled) return electron.launch(options);
      if (options.env?.ROC_SMOKE !== '1' || options.env?.ROC_DATA_ROOT !== dataRoot) {
        throw new Error('smoke_storage_fixture_requires_isolated_smoke_profile');
      }
      // Packaged apps can start background credential reads before launch resolves.
      // Hold only encrypted fixture files until the process-local backend is installed.
      const secrets = join(dataRoot, 'secrets');
      const held = mkdtempSync(join(dataRoot, '.smoke-storage-'));
      const names = existsSync(secrets) ? readdirSync(secrets) : [];
      let application;
      try {
        for (const name of names) renameSync(join(secrets, name), join(held, name));
        application = await electron.launch(options);
        await fixture.install(application, dataRoot);
        return application;
      } catch (error) {
        await application?.close();
        throw error;
      } finally {
        mkdirSync(secrets, {recursive: true, mode: 0o700});
        for (const name of readdirSync(held)) {
          if (existsSync(join(secrets, name))) throw new Error('smoke_storage_fixture_restore_conflict');
          renameSync(join(held, name), join(secrets, name));
        }
        rmdirSync(held);
      }
    },
    async install(application, dataRoot) {
      if (!enabled) return;
      await application.evaluate(({ safeStorage }, input) => {
        if (process.env.ROC_SMOKE !== '1' || process.env.ROC_DATA_ROOT !== input.dataRoot) {
          throw new Error('smoke_storage_fixture_requires_isolated_smoke_profile');
        }
        const { createCipheriv, createDecipheriv, randomBytes } = process.getBuiltinModule('node:crypto');
        const key = Buffer.from(input.key, 'base64');
        safeStorage.isAsyncEncryptionAvailable = async () => true;
        safeStorage.encryptStringAsync = async plaintext => {
          const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv);
          const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
          return Buffer.concat([iv, cipher.getAuthTag(), encrypted]);
        };
        safeStorage.decryptStringAsync = async encrypted => {
          const bytes = Buffer.from(encrypted);
          const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
          decipher.setAuthTag(bytes.subarray(12, 28));
          return { result: Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8'),
            shouldReEncrypt: false };
        };
      }, { key, dataRoot });
    }
  };
  return fixture;
}
