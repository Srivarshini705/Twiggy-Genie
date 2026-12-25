import Link from 'next/link';

export default function NotFound() {
  return (
    <main className="loading-screen">
      <div>
        <h1>Page not found</h1>
        <p>That page is not available.</p>
        <Link className="primary-button" href="/">Return home</Link>
      </div>
    </main>
  );
}
