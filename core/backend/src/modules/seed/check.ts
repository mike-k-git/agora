import { SEED_PASSWORD, type SeedScenario, scenarioEmails } from "./scenario";

// The seed's own proof that it worked: every account signs in through the
// running backend's login route, the way a person on the login page does,
// and /auth/me must show the buildings and roles the scenario gave it.
// Returns one line per mismatch; empty means the seed works.

interface MeOrganization {
  organizationName: string | null;
  isAdmin: boolean;
  memberships: { unit: string | null; unitRole: string }[];
}

// What /auth/me must show for one account, in the scenario's buildings only:
// an account may belong to other buildings made by hand in dev.
type Expected = Map<string, { isAdmin: boolean; roles: string[] }>;

function expectedFor(scenario: SeedScenario, email: string): Expected {
  const expected: Expected = new Map();
  for (const building of scenario.buildings) {
    const roles = building.residents
      .filter((resident) => resident.email === email)
      .map((resident) => `${resident.unit} ${resident.role}`);
    const isAdmin = building.admin === email;
    if (isAdmin || roles.length > 0) {
      expected.set(building.name, { isAdmin, roles: roles.sort() });
    }
  }
  return expected;
}

function describe(entry: { isAdmin: boolean; roles: string[] } | undefined): string {
  if (entry === undefined) {
    return "no access";
  }
  const parts = [...(entry.isAdmin ? ["admin"] : []), ...entry.roles];
  return parts.length > 0 ? parts.join(", ") : "member with no role";
}

// Each call has a deadline: a backend that accepts and never answers fails
// the seed instead of hanging it.
const REQUEST_TIMEOUT_MS = 10_000;

async function postJson(baseUrl: string, path: string, body: unknown): Promise<Response> {
  return fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
}

async function checkAccount(
  baseUrl: string,
  scenario: SeedScenario,
  email: string,
): Promise<string[]> {
  const login = await postJson(baseUrl, "/auth/login", { email, password: SEED_PASSWORD });
  if (login.status !== 200) {
    return [`${email}: sign-in answered ${login.status}, expected 200`];
  }
  const tokens = (await login.json()) as { accessToken: string; refreshToken: string };
  try {
    const me = await fetch(`${baseUrl}/auth/me`, {
      headers: { authorization: `Bearer ${tokens.accessToken}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (me.status !== 200) {
      return [`${email}: /auth/me answered ${me.status}, expected 200`];
    }
    const { organizations } = (await me.json()) as { organizations: MeOrganization[] };
    const expected = expectedFor(scenario, email);
    const problems: string[] = [];
    for (const building of scenario.buildings) {
      const found = organizations.find((organization) => organization.organizationName === building.name);
      const actual =
        found === undefined
          ? undefined
          : {
              isAdmin: found.isAdmin,
              roles: found.memberships.map((membership) => `${membership.unit} ${membership.unitRole}`).sort(),
            };
      const want = expected.get(building.name);
      if (describe(actual) !== describe(want)) {
        problems.push(`${email} in ${building.name}: has ${describe(actual)}, expected ${describe(want)}`);
      }
    }
    return problems;
  } finally {
    // Signing in made a session; end it so checks do not pile them up.
    await postJson(baseUrl, "/auth/logout", { refreshToken: tokens.refreshToken });
  }
}

// The superuser is not signed in: its password is not the seed's (prod asks
// for it at `make superuser-create`). Its right was used to approve the
// buildings, which the admins' checks show.
export async function checkScenario(baseUrl: string, scenario: SeedScenario): Promise<string[]> {
  const problems: string[] = [];
  for (const email of new Set(scenarioEmails(scenario))) {
    problems.push(...(await checkAccount(baseUrl, scenario, email)));
  }
  return problems;
}
