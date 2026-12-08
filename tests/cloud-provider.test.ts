import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { unsupportedCloudProvider } from '../src/lib/files/safNames.ts';

describe('unsupportedCloudProvider', () => {
  it('flags Google Drive and other cloud SAF providers by authority', () => {
    assert.equal(
      unsupportedCloudProvider(
        'content://com.google.android.apps.docs.storage/tree/acc%3D1%3Bdoc%3D123',
      ),
      'Google Drive',
    );
    assert.equal(
      unsupportedCloudProvider(
        'content://com.google.android.apps.docs.storage.legacy/enc%3Dabc',
      ),
      'Google Drive',
    );
    assert.equal(
      unsupportedCloudProvider(
        'content://com.microsoft.skydrive.content.StorageAccessProvider/tree/root',
      ),
      'OneDrive',
    );
    assert.equal(
      unsupportedCloudProvider(
        'content://com.dropbox.product.android.dbapp.document_provider/tree/books',
      ),
      'Dropbox',
    );
    assert.equal(
      unsupportedCloudProvider('content://com.box.android.documents/tree/folder'),
      'Box',
    );
    assert.equal(
      unsupportedCloudProvider('content://org.nextcloud.documents/tree/books'),
      'Nextcloud',
    );
  });

  it('allows USB volumes, SD cards, phone storage, Downloads, and file URIs', () => {
    assert.equal(
      unsupportedCloudProvider(
        'content://com.android.externalstorage.documents/tree/BC72-B058%3AAudiobooks',
      ),
      null,
    );
    assert.equal(
      unsupportedCloudProvider(
        'content://com.android.externalstorage.documents/tree/primary%3AAudiobooks',
      ),
      null,
    );
    assert.equal(
      unsupportedCloudProvider(
        'content://com.android.providers.downloads.documents/tree/raw%3A%2Fstorage%2Femulated%2F0%2FDownload',
      ),
      null,
    );
    assert.equal(unsupportedCloudProvider('file:///storage/emulated/0/Audiobooks'), null);
  });
});
