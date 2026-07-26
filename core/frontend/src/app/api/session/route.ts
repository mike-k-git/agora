import { withSession } from "@/lib/api/handler";

export async function GET() {
  return withSession((viewer) => viewer);
}
