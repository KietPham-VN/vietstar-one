import { S3Client } from "bun";

const endpoint = Bun.argv[2];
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
	bucket: "vietstar-assets",
	virtualHostedStyle: false,
});
const id = crypto.randomUUID();
const path = `infra-smoke/${id}.txt`;
const object = client.file(path);
const content = `Vietstar One infrastructure smoke ${id}`;

try {
	await object.write(content);
	if ((await object.text()) !== content) {
		throw new Error(
			"Downloaded object content differed from the uploaded content.",
		);
	}
} catch {
	// S3 errors may contain signed request details. Report the operation and object name.
	console.error(`Garage could not complete S3 upload/download for ${path}.`);
	process.exitCode = 1;
}

try {
	await object.delete();
	if (await object.exists()) {
		throw new Error("Object still exists after deletion.");
	}
} catch {
	console.error(`Garage could not verify cleanup of S3 object ${path}.`);
	process.exitCode = 1;
}

if (!process.exitCode) {
	console.log("Garage S3 upload, download, and deletion passed.");
}
