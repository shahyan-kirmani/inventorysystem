import { Link } from 'react-router-dom';

export function NotFoundPage() {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3">
      <h1 className="text-2xl font-semibold">404</h1>
      <p className="text-sm text-muted-foreground">That page does not exist.</p>
      <Link to="/" className="text-sm text-primary underline">
        Back to the dashboard
      </Link>
    </div>
  );
}
