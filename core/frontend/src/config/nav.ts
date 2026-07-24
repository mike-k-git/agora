import { routes } from '../lib/routes';
import type { LucideIcon } from 'lucide-react';
import {    LayoutDashboard, Vote, BookText, Lightbulb, Users,
            ShieldCheck, MessageCircle } from 'lucide-react';

type NavItem = {
    name: string;
    href: string;
    icon: LucideIcon;
    adminOnly?: boolean;
};

export const navItems: NavItem[] = [
    {
        name: 'Dashboard',
        href: routes.dashboard,
        icon: LayoutDashboard,
    },
    {
        name: 'Motions',
        href: routes.motions,
        icon: Vote,
    },
    {
        name: 'Bylaws',
        href: routes.bylaws,
        icon: BookText ,
    },
    {
        name: 'Proposals',
        href: routes.proposals,
        icon: Lightbulb,
    },
    {
        name: 'Residents',
        href: routes.residents,
        icon: Users,
    },
    {
        name: 'Chat',
        href: routes.chat,
        icon: MessageCircle,
    },
    {
        name: 'Admin',
        href: routes.admin,
        icon: ShieldCheck,
        adminOnly: true,
    },
];