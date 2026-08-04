export const routes = {
    home: '/',
    login: '/login',
    register: '/register',

    dashboard: '/dashboard',
    
    motions: '/motions',
    motionsNew: '/motions/new',
    motion: (motionId: string) => `/motions/${motionId}`,

    bylaws: '/bylaws',
    bylawClause: (clauseId: string) => `/bylaws/${clauseId}`,

    proposals: '/proposals',
    proposal: (proposalId: string) => `/proposals/${proposalId}`,

    residents: '/residents',
    resident: (unitId: string) => `/residents/${unitId}`,

    notifications: '/notifications',

    search: '/search',

    chat: '/chat',

    // `/admin` is deliberately absent: administration is a panel the session
    // switches into, not a place to navigate to. `src/proxy.ts` redirects the
    // retired path.
    settings: '/settings',


} as const;