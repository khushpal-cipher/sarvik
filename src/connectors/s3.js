import { S3Client, ListObjectsV2Command, GetObjectCommand } from '@aws-sdk/client-s3';

// S3, on the source interface (src/sources.js):
//   connect  an access key with s3:ListBucket and s3:GetObject on one bucket: AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY
//            (AWS_SESSION_TOKEN if temporary); refused before any call without them. "public": true reads a bucket
//            that is open to everyone: requests go unsigned and no key is needed or sent
//   list     ListObjectsV2 under the prefix, page by page; text objects up to 1 MB
//   version  the ETag from the listing: same as the stored current version -> kept, no GetObject
//   fetch    GetObject
// Source config: { "name": "kb-bucket", "type": "s3", "bucket": "<bucket>", "prefix": "kb/", "region": "eu-west-1" }
// KIF_S3_ENDPOINT points the client at a local stand-in (tests); unset, AWS's own endpoint.
export const S3_NEEDS = 'AWS credentials: an IAM access key with s3:ListBucket and s3:GetObject on the one bucket, in AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY';
const TEXT = /\.(md|markdown|txt|html?|json|csv)$/i;
const MAX = 1_000_000; // shortcut: objects over 1 MB are skipped, not chunked; raise when a real bucket needs it
const fail = (e, what) => Object.assign(new Error(`s3 ${what}: AWS returned ${e.$metadata?.httpStatusCode ?? 'an error'} ${e.name ?? ''}`.trim()), { status: e.$metadata?.httpStatusCode });

export default {
  type: 's3',
  connect(src, { env = process.env } = {}) {
    if (!src.bucket) throw new Error(`s3 source "${src.name}" needs "bucket"`);
    if (src.public !== true && (!env.AWS_ACCESS_KEY_ID || !env.AWS_SECRET_ACCESS_KEY)) throw new Error(`no ${S3_NEEDS}`);
    return { src, s3: new S3Client({
      region: src.region ?? env.AWS_REGION ?? 'us-east-1',
      // the SDK insists on a key even when nothing is signed: this placeholder is never sent
      ...(src.public === true ? { signer: { sign: async r => r }, credentials: { accessKeyId: 'unsigned', secretAccessKey: 'unsigned' } }
        : { credentials: { accessKeyId: env.AWS_ACCESS_KEY_ID, secretAccessKey: env.AWS_SECRET_ACCESS_KEY, sessionToken: env.AWS_SESSION_TOKEN } }),
      ...(env.KIF_S3_ENDPOINT && { endpoint: env.KIF_S3_ENDPOINT, forcePathStyle: true }),
    }) };
  },
  async list({ src, s3 }) {
    const out = [];
    let token;
    do {
      let page;
      try { page = await s3.send(new ListObjectsV2Command({ Bucket: src.bucket, Prefix: src.prefix, ContinuationToken: token })); }
      catch (e) { throw fail(e, `list ${src.bucket}`); }
      for (const o of page.Contents ?? []) if (TEXT.test(o.Key) && !(o.Size > MAX))
        out.push({ ext_id: `${src.bucket}/${o.Key}`, key: o.Key, version: String(o.ETag ?? '').replaceAll('"', '') });
      token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token);
    return out;
  },
  async fetch({ src, s3 }, { ext_id, key, version }) {
    try {
      const { Body } = await s3.send(new GetObjectCommand({ Bucket: src.bucket, Key: key }));
      return { ext_id, title: key, version, content: await Body.transformToString() };
    } catch (e) { throw fail(e, `get ${ext_id}`); }
  },
};
