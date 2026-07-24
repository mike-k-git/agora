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

    admin: '/admin',
    settings: '/settings',


} as const;