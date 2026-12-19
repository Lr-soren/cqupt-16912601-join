'use strict';

const form = document.querySelector('#join');
const status = document.querySelector('#status');
const match = /^#v1\.(\d{10})\.([A-Za-z0-9_-]{43})$/.exec(location.hash);
const issueURL = 'https://github.com/Lr-soren/cqupt-16912601-join/issues/new';

function showError(message) {
  status.textContent = message;
  status.classList.add('error');
}

function decodeKey(value) {
  return Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/') + '='), c => c.charCodeAt(0));
}

function base64url(bytes) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

if (!match || Date.now() >= Number(match[1]) * 1000) {
  showError('邀请链接缺失或已到期，请向班级管理员索取有效链接。');
} else if (!window.crypto?.subtle) {
  showError('当前浏览器不支持安全申请，请使用系统浏览器打开链接。');
} else {
  const [ , expiry, key ] = match;
  const date = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeZone: 'Asia/Shanghai' }).format(new Date(Number(expiry) * 1000));
  status.textContent = `邀请有效期至 ${date}（北京时间）`;
  form.hidden = false;
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const login = form.elements.login.value.trim().toLowerCase();
    if (!/^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/.test(login) || login.includes('--')) {
      showError('请填写有效的 GitHub 用户名。');
      return;
    }
    if (Date.now() >= Number(expiry) * 1000) {
      showError('邀请链接已到期，请向班级管理员索取新链接。');
      return;
    }
    const button = form.querySelector('button');
    button.disabled = true;
    try {
      const cryptoKey = await crypto.subtle.importKey('raw', decodeKey(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
      const message = new TextEncoder().encode(`ic16912601-join-v1\n${login}\n${expiry}`);
      const proof = base64url(new Uint8Array(await crypto.subtle.sign('HMAC', cryptoKey, message)));
      const target = new URL(issueURL);
      target.searchParams.set('title', '班级代码共创申请');
      target.searchParams.set('body', `CQUPT-JOIN-V1\nexpires=${expiry}\nproof=${proof}`);
      location.assign(target);
    } catch {
      button.disabled = false;
      showError('生成申请失败，请重新打开邀请链接再试。');
    }
  });
}
