
export function PageShell({ title }: { title: string }) {
    return (
        <div className="p6">
            <h1 className="text-2xl font-bold mb-4">{title}</h1>
            <p className="text-gray-600">This is the page shell component.</p>
        </div>
    );
}