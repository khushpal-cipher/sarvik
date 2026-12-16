import { S3Client, ListObjectsV2Command, GetObjectCommand } from '@aws-sdk/client-s3';

// S3 connector, the same pattern as gdocs.js:
//   auth     an access key with s3:ListBucket and s3:GetObject on one bucket: AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY
//            (AWS_SESSION_TOKEN if temporary); refused before any call without them
//   fetch    ListObjectsV2 under the prefix, page by page, then GetObject for each text object
//   change   the ETag from the listing is the version: same ETag as the stored current version -> { unchanged: true }
//            and no GetObject
//   re-sync  the full listing goes to ingest(): a changed object replaces its old version, a deleted one is superseded
// Source config: { "name": "kb-bucket", "type": "s3", "bucket": "<bucket>", "prefix": "kb/", "region": "eu-west-1" }
// KIF_S3_ENDPOINT points the client at a local stand-in (tests); unset, AWS's own endpoint.
export const S3_NEEDS = 'AWS credentials: an IAM access key with s3:ListBucket and s3:GetObject on the one bucket, in AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY';
const TEXT = /\.(md|markdown|txt|html?|json|csv)$/i;
const MAX = 1_000_000; // shortcut: objects over 1 MB are skipped, not chunked; raise when a real bucket needs it

export async function pull(src, { env = process.env, known = new Map() } = {}) {
  if (!src.bucket) throw new Error(`s3 source "${src.name}" needs "bucket"`);
  if (!env.AWS_ACCESS_KEY_ID || !env.AWS_SECRET_ACCESS_KEY) throw new Error(`no ${S3_NEEDS}`);
  const s3 = new S3Client({
    region: src.region ?? env.AWS_REGION ?? 'us-east-1',
    credentials: { accessKeyId: env.AWS_ACCESS_KEY_ID, secretAccessKey: env.AWS_SECRET_ACCESS_KEY, sessionToken: env.AWS_SESSION_TOKEN },
    ...(env.KIF_S3_ENDPOINT && { endpoint: env.KIF_S3_ENDPOINT, forcePathStyle: true }),
  });
  const fail = (e, what) => Object.assign(new Error(`s3 ${what}: AWS returned ${e.$metadata?.httpStatusCode ?? 'an error'} ${e.name ?? ''}`.trim()), { status: e.$metadata?.httpStatusCode });
  const out = [];
  let token;
  do {
    let page;
    try { page = await s3.send(new ListObjectsV2Command({ Bucket: src.bucket, Prefix: src.prefix, ContinuationToken: token })); }
    catch (e) { throw fail(e, `list ${src.bucket}`); }
    for (const o of page.Contents ?? []) {
      if (!TEXT.test(o.Key) || o.Size > MAX) continue;
      const ext_id = `${src.bucket}/${o.Key}`, version = String(o.ETag ?? '').replaceAll('"', '');
      if (version && known.get(ext_id) === version) { out.push({ ext_id, unchanged: true }); continue; }
      try {
        const { Body } = await s3.send(new GetObjectCommand({ Bucket: src.bucket, Key: o.Key }));
        out.push({ ext_id, title: o.Key, version, content: await Body.transformToString() });
      } catch (e) { throw fail(e, `get ${ext_id}`); }
    }
    token = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (token);
  return out;
}
