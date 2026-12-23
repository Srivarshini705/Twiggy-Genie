import ReactMarkdown from 'react-markdown';

export default function SafeMarkdown({ children }: { children: string }) {
  return (
    <div className="chat-content">
      <ReactMarkdown skipHtml>{children}</ReactMarkdown>
    </div>
  );
}
