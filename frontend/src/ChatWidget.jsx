import React, { useState, useEffect, useRef } from 'react';
import { sendChatMessage } from './api';
import { Icon } from './Icons.jsx';

const SHADOW_FLOAT = '0 0 0 1px rgba(43,42,38,0.07), 0 12px 28px -8px rgba(43,42,38,0.16), 0 2px 6px -2px rgba(43,42,38,0.06)';

const T = {
  bg0: "#ffffff", bg1: "#ffffff", bg2: "#fffaf0", bg3: "#fff4c2",
  border: "#f1e6bd", border2: "#e5d58f",
  accent: "#ffd21f", accentDim: "#fff4c2", accentHover: "#ffdd55", accentInk: "#7a5c00",
  green: "#137a46", greenDim: "#137a4618",
  red: "#c4271b", redDim: "#c4271b18",
  amber: "#955700", amberDim: "#95570018",
  purple: "#6b3fc4", purpleDim: "#6b3fc418",
  text0: "#2b2a26", text1: "#4a4842", text2: "#6b675c", text3: "#8f8a7c",
  font: "var(--font-primary)",
  fontMono: "var(--font-secondary)",
  fontDisplay: "var(--font-primary)",
};

export default function ChatWidget() {
  const [isOpen, setIsOpen] = useState(false);
  const [messages, setMessages] = useState([{
    sender: 'bot',
    text: "Hi there! Welcome to Customer Support. How can I help you with your parking today?"
  }]);
  const [input, setInput] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [conversationId, setConversationId] = useState(null);
  
  const endOfMessagesRef = useRef(null);

  // Safe lightweight formatter for **bold**, `code`, and bullet/numbered lines
  function renderInline(line) {
    return line.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((part, idx) => {
      if (part.startsWith('**') && part.endsWith('**')) {
        return <strong key={idx} style={{ fontWeight: 700, color: '#1f1e1a' }}>{part.slice(2, -2)}</strong>;
      }
      if (part.startsWith('`') && part.endsWith('`')) {
        return (
          <code key={idx} style={{
            fontFamily: T.fontMono, fontSize: 11.5, fontWeight: 700,
            background: '#ffffff', border: '1px solid #e5e3dc',
            borderRadius: 5, padding: '1px 5px', color: '#1f1e1a'
          }}>{part.slice(1, -1)}</code>
        );
      }
      return part;
    });
  }

  function renderMessage(text) {
    const lines = String(text || '').split('\n');
    return lines.map((raw, i) => {
      const line = raw.trim();
      if (!line) return <div key={i} style={{ height: 6 }} />;
      const bullet = line.match(/^[-*•]\s+(.*)$/);
      if (bullet) {
        return (
          <div key={i} style={{ display: 'flex', gap: 7, alignItems: 'flex-start', marginTop: i ? 3 : 0 }}>
            <span style={{ width: 5, height: 5, borderRadius: '50%', background: '#1f1e1a', marginTop: 7, flexShrink: 0 }} />
            <span>{renderInline(bullet[1])}</span>
          </div>
        );
      }
      const num = line.match(/^(\d+\.)\s+(.*)$/);
      if (num) {
        return (
          <div key={i} style={{ display: 'flex', gap: 6, alignItems: 'flex-start', marginTop: i ? 3 : 0 }}>
            <strong style={{ fontWeight: 700, color: '#1f1e1a', flexShrink: 0 }}>{num[1]}</strong>
            <span>{renderInline(num[2])}</span>
          </div>
        );
      }
      return <div key={i} style={{ marginTop: i ? 4 : 0 }}>{renderInline(line)}</div>;
    });
  }

  useEffect(() => {
    if (endOfMessagesRef.current) {
      endOfMessagesRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages, isOpen]);

  const handleSend = async (e) => {
    e.preventDefault();
    if (!input.trim() || isLoading) return;

    const userMessage = input.trim();
    setMessages(prev => [...prev, { sender: 'user', text: userMessage }]);
    setInput('');
    setIsLoading(true);

    try {
      const res = await sendChatMessage(userMessage, conversationId);
      if (res.success) {
        setConversationId(res.conversationId);
        setMessages(prev => [...prev, { sender: 'bot', text: res.reply }]);
      } else {
        setMessages(prev => [...prev, { sender: 'bot', text: "Sorry, I ran into an error processing that request." }]);
      }
    } catch (err) {
      setMessages(prev => [...prev, { sender: 'bot', text: "Error connecting to server. Please try again later." }]);
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <>
      {/* Floating Action Button */}
      <button
        type="button"
        className={`pn-chat-fab${isOpen ? " pn-selected" : ""}`}
        onClick={() => setIsOpen(!isOpen)}
        aria-label={isOpen ? "Close customer support" : "Open customer support"}
        style={{
          position: 'fixed', bottom: 24, right: 24, zIndex: 9999,
          width: 52, height: 52, borderRadius: '50%',
          background: T.accent,
          border: `1px solid ${isOpen ? 'transparent' : '#1f1e1a'}`,
          boxShadow: SHADOW_FLOAT,
          color: T.text0, display: 'flex', alignItems: 'center', justifyContent: 'center',
          cursor: 'pointer',
          transform: isOpen ? 'scale(0.96)' : 'scale(1)'
        }}
      >
        <span key={isOpen ? "open" : "closed"} className="pn-chat-fab-icon">
          <Icon name={isOpen ? "x" : "chat-circle"} size={24} color={T.text0} />
        </span>
      </button>

      {/* Chat Window */}
      {isOpen && (
        <div className="pn-chat-window" style={{
          position: 'fixed', bottom: 88, right: 24, zIndex: 9998,
          width: 352, height: 492, maxHeight: 'calc(100vh - 110px)', maxWidth: 'calc(100vw - 32px)',
          borderRadius: 18,
          background: T.bg1, border: `1px solid ${T.border2}`,
          boxShadow: SHADOW_FLOAT,
          display: 'flex', flexDirection: 'column', overflow: 'hidden',
          fontFamily: T.font
        }}>
          {/* Header */}
          <div style={{
            background: T.bg2, padding: '14px 18px',
            borderBottom: `1px solid ${T.border}`,
            display: 'flex', alignItems: 'center', justifyContent: 'space-between'
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <div style={{
                width: 8, height: 8, borderRadius: '50%', background: T.green
              }} />
              <div style={{ color: T.text0, fontWeight: 700, fontSize: 14 }}>Customer Support</div>
            </div>
            <button onClick={() => setIsOpen(false)} aria-label="Close chat" style={{
              background: 'transparent', border: 'none', color: T.text2, cursor: 'pointer',
              padding: 4, display: 'flex', alignItems: 'center', justifyContent: 'center', borderRadius: 6
            }}>
              <Icon name="x" size={16} color={T.text2} />
            </button>
          </div>

          {/* Messages Area */}
          <div style={{
            flex: 1, padding: 16, overflowY: 'auto',
            display: 'flex', flexDirection: 'column', gap: 10,
            background: T.bg1
          }}>
            {messages.map((m, i) => (
              <div key={i} className="pn-msg" style={{
                alignSelf: m.sender === 'user' ? 'flex-end' : 'flex-start',
                maxWidth: '85%', padding: '10px 14px', borderRadius: 14,
                background: m.sender === 'user' ? '#fff4c2' : '#f7f6f2',
                border: `1px solid ${m.sender === 'user' ? '#ecd46a' : '#e5e3dc'}`,
                color: '#1f1e1a',
                fontSize: 13, lineHeight: 1.5, wordWrap: 'break-word'
              }}>
                {renderMessage(m.text)}
              </div>
            ))}
            {isLoading && (
              <div style={{
                alignSelf: 'flex-start', padding: '10px 14px', borderRadius: 14,
                background: T.bg2, border: `1px solid ${T.border}`, color: T.text2, fontSize: 13
              }}>
                Typing...
              </div>
            )}
            <div ref={endOfMessagesRef} />
          </div>

          {/* Input Area */}
          <form onSubmit={handleSend} style={{
            padding: 12, background: T.bg1, borderTop: `1px solid ${T.border}`,
            display: 'flex', gap: 8, alignItems: 'center'
          }}>
            <input 
              value={input} onChange={e => setInput(e.target.value)}
              placeholder="Ask me about parking..."
              style={{
                flex: 1, background: '#ffffff', border: '1px solid #d9d6cc',
                borderRadius: 999, padding: '10px 16px', color: T.text0,
                outline: 'none', fontSize: 13, fontFamily: T.font
              }}
            />
            <button 
              type="submit" 
              aria-label="Send message"
              disabled={isLoading || !input.trim()}
              style={{
                background: (isLoading || !input.trim()) ? T.bg3 : T.accent,
                color: (isLoading || !input.trim()) ? T.text3 : T.text0,
                border: 'none', borderRadius: '50%', width: 40, height: 40, flexShrink: 0,
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                cursor: (isLoading || !input.trim()) ? 'not-allowed' : 'pointer',
                transition: 'background 0.15s'
              }}
            >
              <Icon name="paper-plane-right" size={18} color={(isLoading || !input.trim()) ? T.text3 : T.text0} />
            </button>
          </form>
        </div>
      )}
    </>
  );
}
