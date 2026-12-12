// Lists every object in a Garage bucket and prints [{ key, size, sha256 }]
// sorted by key, for backup manifests and restore verification. Credentials
// come from the environment only.
import { S3Client } from "bun";

const endpoint = Bun.argv[2];
const bucket = Bun.argv[3] ?? "vietstar-assets";
const accessKeyId = Bun.env.VIETSTAR_GARAGE_ACCESS_KEY;
const secretAccessKey = Bun.env.VIETSTAR_GARAGE_SECRET_KEY;
if (
	!endpoint ||
	!["127.0.0.1", "localhost", "[::1]"].includes(new URL(endpoint).hostname) ||
	!accessKeyId ||
	!secretAccessKey
) {
	throw new Error(
		"A loopback endpoint and local Garage credentials are required.",
	);
}

const client = new S3Client({
	endpoint,
	accessKeyId,
	secretAccessKey,
	region: "garage",
	bucket,
	virtualHostedStyle: false,
});

type Entry = { key: string; size: number; sha256: string };
const entries: Entry[] = [];
let continuationToken: string | undefined;
try {
	do {
		const page = await client.list({ maxKeys: 1000, continuationToken });
		for (const object of page.contents ?? []) {
			const bytes = new Uint8Array(await client.file(object.key).arrayBuffer());
			const sha256 = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
			entries.push({ key: object.key, size: bytes.byteLength, sha256 });
		}
		continuationToken = page.isTruncated
			? page.nextContinuationToken
			: undefined;
	} while (continuationToken);
} catch {
	// S3 errors may contain signed request details. Report the operation only.
	console.error(`Could not list and download the objects of bucket ${bucket}.`);
	process.exit(1);
}

entries.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
console.log(JSON.stringify(entries));
