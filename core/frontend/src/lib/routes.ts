export const routes = {
    home: '/',
    login: '/login',
    register: '/register',
    privacy: '/privacy',
    terms: '/terms',
    verify: '/verify',

    /**
     * Where a signed-in account with no building lands. Every other signed-in
     * route is scoped to one, so this is the whole app until an administrator
     * adds them to a building.
     */
    welcome: '/welcome',

    /**
     * The page where a user can join a building.
     */
    join: '/join',

    dashboard: '/dashboard',
    
    motions: '/motions',
    motionsNew: '/motions/new',
    motion: (motionId: string) => `/motions/${motionId}`,
    motionEdit: (motionId: string) => `/motions/${motionId}/edit`,

    bylaws: '/bylaws',
    bylawClause: (clauseId: string) => `/bylaws/${clauseId}`,

    proposals: '/proposals',
    proposal: (proposalId: string) => `/proposals/${proposalId}`,

    units: '/units',
    unit: (unitId: string) => `/units/${unitId}`,

    notifications: '/notifications',

    search: '/search',

    chat: '/chat',

    // `/admin` is deliberately absent: administration is a panel the session
    // switches into, not a place to navigate to. `src/proxy.ts` redirects the
    // retired path.
    settings: '/settings',
    organizationSettings: '/organization-settings',


} as const;
