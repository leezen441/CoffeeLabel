import { isDbConfigured, listLibrary } from "@/lib/db";

export const dynamic = "force-dynamic";

const NO_DB = () =>
  Response.json(
    { error: "no-database", message: "No DATABASE_URL configured." },
    { status: 503 },
  );

export async function GET() {
  if (!isDbConfigured()) return NO_DB();
  try {
    return Response.json(await listLibrary());
  } catch (err) {
    return Response.json({ error: "db-error", message: String(err) }, { status: 500 });
  }
}
