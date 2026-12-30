import { useLayoutEffect, useMemo, useRef } from 'react';

// Hiển thị nội dung HTML "đúng chuẩn": render trong <iframe sandbox> để tài liệu
// có document context riêng (giữ nguyên <head>/<style>/CSS), cô lập hoàn toàn khỏi
// CSS của app, đồng thời chặn <script> để an toàn (không XSS cho cả người xem công khai).
//
// sandbox: có allow-scripts (để HTML render bằng JS — vd dashboard — hiển thị đầy
// đủ) NHƯNG KHÔNG có allow-same-origin ⇒ script chạy ở origin cô lập (opaque),
// không đọc/ghi được cookie hay dữ liệu của app. allow-popups + escape ⇒ link
// trong nội dung mở được ra tab mới (kèm <base target="_blank"> bên dưới).
// allow-downloads ⇒ nút xuất file trong tài liệu (VD phiếu yêu cầu spec) tải được file.
//
// Lưu nháp: origin opaque nên localStorage thật ném lỗi. Thay vì mở allow-same-origin
// (tài liệu sẽ đọc được phiên đăng nhập của app), chèn vào tài liệu một localStorage
// giả; trang cha lưu hộ vào localStorage của app, tách theo docId.

const STORE_PREFIX = 'docs-web:doc-store:';
// Giới hạn mỗi tài liệu (ký tự): localStorage của app chỉ khoảng 5 triệu ký tự.
const STORE_LIMIT = 500_000;
const MSG_TYPE = 'docs-web-store';

type StoreData = Record<string, string>;

// Đọc dữ liệu đã lưu của một tài liệu; null = trình duyệt chặn localStorage.
function readStore(docId: string): StoreData | null {
  let raw: string | null;
  try {
    raw = localStorage.getItem(STORE_PREFIX + docId);
  } catch {
    return null;
  }
  const out: StoreData = {};
  try {
    const val: unknown = JSON.parse(raw ?? '{}');
    if (val && typeof val === 'object') {
      for (const [k, v] of Object.entries(val)) {
        if (typeof v === 'string') out[k] = v;
      }
    }
  } catch {
    // Dữ liệu hỏng → coi như chưa có nháp.
  }
  return out;
}

// Áp một thay đổi từ tài liệu. Đọc lại bản đang lưu trước khi ghi để hai tab cùng mở
// một tài liệu không xoá khoá của nhau. Trả false khi không ghi được.
function applyChange(docId: string, key: unknown, value: unknown): boolean {
  const data = readStore(docId);
  if (!data) return false;
  if (key === null) {
    for (const k of Object.keys(data)) delete data[k];
  } else if (typeof key !== 'string') {
    return false;
  } else if (typeof value === 'string') {
    data[key] = value;
  } else {
    delete data[key];
  }
  try {
    if (Object.keys(data).length === 0) {
      localStorage.removeItem(STORE_PREFIX + docId);
      return true;
    }
    const raw = JSON.stringify(data);
    // Chặn lại ở trang cha: script trong tài liệu có thể gửi thẳng, bỏ qua giới hạn ở khung.
    if (raw.length > STORE_LIMIT * 2) return false;
    localStorage.setItem(STORE_PREFIX + docId, raw);
    return true;
  } catch {
    return false;
  }
}

// Script chèn đầu tài liệu: localStorage giả, mỗi lần ghi thì báo trang cha lưu.
// Trang cha báo không lưu được (hết chỗ) → lần ghi sau ném lỗi như localStorage thật.
function buildStoreScript(data: StoreData, token: string): string {
  // Mã hoá "<" để dữ liệu nháp chứa "</script>" không cắt ngang thẻ script.
  const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');
  return (
    '<script>(function(){' +
    `var m=new Map(Object.entries(${json(data)})),token=${json(token)},bad=false;` +
    `function send(k,v){parent.postMessage({type:${json(MSG_TYPE)},token:token,key:k,value:v},'*')}` +
    'addEventListener("message",function(e){var d=e.data;' +
    `if(e.source===parent&&d&&d.type===${json(MSG_TYPE)}){e.stopImmediatePropagation();bad=!d.ok}});` +
    'var s={getItem:function(k){k=String(k);return m.has(k)?m.get(k):null},' +
    'setItem:function(k,v){k=String(k);v=String(v);var n=k.length+v.length;' +
    'm.forEach(function(x,y){if(y!==k)n+=x.length+y.length});' +
    `if(n>${STORE_LIMIT})throw new DOMException("Vượt giới hạn lưu nháp","QuotaExceededError");` +
    'm.set(k,v);send(k,v);' +
    'if(bad)throw new DOMException("Không lưu được nháp","QuotaExceededError")},' +
    'removeItem:function(k){k=String(k);m.delete(k);send(k)},' +
    'clear:function(){m.clear();send(null)},' +
    'key:function(i){return Array.from(m.keys())[i]??null},' +
    'get length(){return m.size}};' +
    'try{Object.defineProperty(window,"localStorage",{value:s,configurable:true})}catch(e){}' +
    '})();</script>'
  );
}

// Dựng chuỗi srcdoc: bọc fragment thành tài liệu tối thiểu và chèn
// <base target="_blank"> để link mở tab mới, không điều hướng phá SPA.
// extra = script lưu nháp (rỗng nếu không dùng), phải đứng trước mọi script của tài liệu.
function buildSrcDoc(html: string, extra: string): string {
  const inject = '<base target="_blank">' + extra;
  // Đã là tài liệu đầy đủ (<html>): chèn <base> vào <head> (tạo <head> nếu thiếu).
  if (/<html[\s>]/i.test(html)) {
    if (/<head[\s>]/i.test(html)) {
      // Thay bằng hàm: nháp có thể chứa "$&", "$1"… mà chuỗi thay thế sẽ hiểu nhầm.
      return html.replace(/<head(\s[^>]*)?>/i, (tag) => tag + inject);
    }
    return html.replace(
      /<html(\s[^>]*)?>/i,
      (tag) => `${tag}<head>${inject}</head>`,
    );
  }
  // Fragment HTML rời: bọc tối thiểu để render đúng.
  return (
    '<!DOCTYPE html><html><head><meta charset="utf-8">' +
    inject +
    '</head><body>' +
    html +
    '</body></html>'
  );
}

export default function HtmlFrame({ value, docId }: { value: string; docId: string }) {
  const frameRef = useRef<HTMLIFrameElement>(null);

  // Chỉ dựng lại khi đổi nội dung / tài liệu: srcDoc khác chuỗi là iframe tải lại, mất
  // phần người xem đang gõ (đổi cỡ chữ, theme, phóng to không được làm tải lại).
  // token: nhận ra tin nhắn của đúng lần dựng này, bỏ tin nhắn muộn của tài liệu trước.
  const { srcDoc, token } = useMemo(() => {
    const newToken = Math.random().toString(36).slice(2);
    const data = readStore(docId);
    return {
      srcDoc: buildSrcDoc(value, data ? buildStoreScript(data, newToken) : ''),
      token: newToken,
    };
  }, [value, docId]);

  // useLayoutEffect: gắn listener trước khi script trong iframe kịp chạy.
  useLayoutEffect(() => {
    const onMessage = (e: MessageEvent) => {
      const win = frameRef.current?.contentWindow;
      if (!win || e.source !== win) return;
      const d = e.data as { type?: unknown; token?: unknown; key?: unknown; value?: unknown } | null;
      if (!d || d.type !== MSG_TYPE || d.token !== token) return;
      const ok = applyChange(docId, d.key, d.value);
      // Origin opaque nên targetOrigin phải là '*'; tin nhắn chỉ mang cờ ok.
      win.postMessage({ type: MSG_TYPE, ok }, '*');
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [docId, token]);

  return (
    <iframe
      ref={frameRef}
      className="html-frame"
      title="Nội dung HTML"
      sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox allow-downloads"
      // Cho phép tài liệu GHI clipboard khi người xem bấm (VD nút Copy của bản export
      // Plan tuần release/test); không cho đọc clipboard, sandbox vẫn không same-origin.
      allow="clipboard-write"
      srcDoc={srcDoc}
    />
  );
}
