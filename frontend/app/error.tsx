'use client';

export default function ErrorPage({
  retry,
}: {
  error: unknown;
  retry: () => void;
}) {
  return (
    <main className="loading-screen" role="alert">
      <div>
        <h1>Something went wrong</h1>
        <p>Genie could not load this page. Please try again.</p>
        <button className="primary-button" type="button" onClick={retry}>Try again</button>
      </div>
    </main>
  );
}
