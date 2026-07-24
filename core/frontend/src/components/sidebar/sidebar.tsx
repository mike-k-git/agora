"use client";

import type { ComponentType } from "react";
import Link from "next/link";
import { navItems } from "../../config/nav";
import { useAuth } from "@/context/auth-context";

function SidebarItem({ name, href, icon: Icon }: { name: string; href: string; icon: ComponentType<{ className?: string }> }) {
    return (
        <Link href={href} className="flex items-center gap-2 rounded-md p-2 text-sm hover:bg-accent">
            <Icon className="h-4 w-4" />
            {name}
        </Link>
    );
}

export function Sidebar() {
    const { session } = useAuth();
    const isAdmin = session?.isAdmin ?? false;

    return (
        <div className="flex h-full w-64 flex-col bg-sidebar text-sidebar-foreground rounded-md">
            <nav className="flex flex-col gap-1 p-3 ">
                {navItems.map((item) => {
                    if (item.adminOnly && !isAdmin) {
                        return null;
                    }
                    return <SidebarItem key={item.name} name={item.name} href={item.href} icon={item.icon} />;
                })}
            </nav>
        </div>
    );
}