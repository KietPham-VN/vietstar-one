import { SQL } from "bun";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is required");
const database = new SQL({ url, connectionTimeout: 5, max: 1 });
try {
	const [row] = await database`select 1 as value`;
	if (row?.value !== 1) throw new Error("Unexpected PostgreSQL query result");
} catch {
	throw new Error(
		"Authenticated query through the published PostgreSQL port failed",
	);
} finally {
	await database.close({ timeout: 5 });
}
