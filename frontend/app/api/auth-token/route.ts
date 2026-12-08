import { auth } from "@/auth";
import { createToken, serviceUserIdFromEmail } from "@/app/lib/auth-token";
import { NextResponse } from "next/server";

// GET /api/auth-token — return a short-lived HMAC token for FastAPI
export async function GET() {
  try {
    const session = await auth();
    if (!session?.user?.email) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const token = await createToken(serviceUserIdFromEmail(session.user.email));
    return NextResponse.json({ token });
  } catch (err: any) {
    console.error("Error in /api/auth-token:", err);
    return NextResponse.json(
      { error: err?.message || "Internal server error" },
      { status: 500 }
    );
  }
}

