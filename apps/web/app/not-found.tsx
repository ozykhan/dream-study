import Link from 'next/link';

export default function NotFound() {
  return (
    <div className="empty card" style={{ marginTop: 40 }}>
      <h1>Not here</h1>
      <p>This page or image doesn&apos;t exist, or it belongs to another browser.</p>
      <Link className="btn" href="/">
        Back to Create
      </Link>
    </div>
  );
}
