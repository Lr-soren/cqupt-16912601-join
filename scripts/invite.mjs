import { createHmac, sign, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const targetRepo = 'Lr-soren/cqupt-ic-16912601';
const intakeRepo = 'Lr-soren/cqupt-16912601-join';
const ownerId = 347230973;
const appId = 6262170;
const title = '班级代码共创申请';
const acceptURL = `https://github.com/${targetRepo}/invitations`;

function isApplication(issue) {
  return issue?.title?.startsWith(title) || issue?.body?.trimStart().startsWith('CQUPT-JOIN-V1');
}

export function verifyApplication(event, config, now = Math.floor(Date.now() / 1000)) {
  const issue = event.issue;
  const login = issue?.user?.login?.toLowerCase();
  if (event.action !== 'opened' || !isApplication(issue) || issue?.pull_request || issue?.user?.type !== 'User' || issue.user.id !== event.sender?.id || !/^[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?$/.test(login || '') || login.includes('--')) return false;
  const parsed = /^CQUPT-JOIN-V1\r?\nexpires=(\d{10})\r?\nproof=([A-Za-z0-9_-]{43})(?:\r?\n|$)/.exec((issue.body || '').trim());
  if (!parsed || !/^[A-Za-z0-9_-]{43}$/.test(config.key || '') || Number(parsed[1]) !== config.expires || now >= config.expires) return false;
  const expected = createHmac('sha256', Buffer.from(config.key, 'base64url')).update(`ic16912601-join-v1\n${login}\n${parsed[1]}`).digest();
  const given = Buffer.from(parsed[2], 'base64url');
  return given.length === expected.length && timingSafeEqual(given, expected);
}

async function github(path, token, method = 'GET', body, allowedStatuses = []) {
  const response = await fetch(`https://api.github.com${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'Content-Type': 'application/json',
      'User-Agent': 'cqupt-16912601-join'
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20000)
  });
  if (!response.ok && !allowedStatuses.includes(response.status)) throw Error(`GitHub API returned ${response.status}`);
  const data = response.status === 204 || !response.ok ? null : await response.json();
  return { status: response.status, data };
}

export async function installationToken(privateKey) {
  const now = Math.floor(Date.now() / 1000);
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const unsigned = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({ iat: now - 45, exp: now + 480, iss: appId })}`;
  const jwt = `${unsigned}.${sign('RSA-SHA256', Buffer.from(unsigned), privateKey).toString('base64url')}`;
  const { data: installation } = await github(`/repos/${targetRepo}/installation`, jwt);
  if (installation.app_id !== appId || installation.account?.id !== ownerId || installation.permissions?.administration !== 'write') throw Error('Unexpected GitHub App installation');
  const { data } = await github(`/app/installations/${installation.id}/access_tokens`, jwt, 'POST', {
    repositories: ['cqupt-ic-16912601'],
    permissions: { administration: 'write' }
  });
  if (!data?.token || data.permissions?.administration !== 'write') throw Error('Repository invitation permission unavailable');
  return data.token;
}

async function reply(issue, message, close = true) {
  const route = `/repos/${intakeRepo}/issues/${issue.number}`;
  await github(`${route}/comments`, process.env.GITHUB_TOKEN, 'POST', { body: message });
  if (close) await github(route, process.env.GITHUB_TOKEN, 'PATCH', { state: 'closed' });
}

async function run() {
  if (process.env.GITHUB_REPOSITORY !== intakeRepo) throw Error('Unexpected intake repository');
  let event = JSON.parse(await readFile(process.env.GITHUB_EVENT_PATH, 'utf8'));
  if (process.env.GITHUB_EVENT_NAME === 'workflow_dispatch') {
    const issueNumber = String(event.inputs?.issue_number || '').trim();
    if (!issueNumber) {
      const config = JSON.parse(process.env.INVITE_CONFIG || '{}');
      if (!/^[A-Za-z0-9_-]{43}$/.test(config.key || '') || !Number.isSafeInteger(config.expires) || config.expires <= Date.now() / 1000) throw Error('Invitation configuration is invalid or expired');
      const token = await installationToken(process.env.APP_PRIVATE_KEY);
      const result = await github(`/repos/${targetRepo}/collaborators/Lr-soren/permission`, token);
      if (result.data?.permission !== 'admin') throw Error('Repository access check failed');
      console.log('Invitation configuration and scoped GitHub App access verified.');
      return;
    }
    if (!/^[1-9][0-9]{0,9}$/.test(issueNumber)) throw Error('Invalid issue number');
    const { data: issue } = await github(`/repos/${intakeRepo}/issues/${issueNumber}`, process.env.GITHUB_TOKEN);
    if (issue.state !== 'open' || issue.pull_request) throw Error('Only open applications can be retried');
    event = { action: 'opened', issue, sender: issue.user };
  }
  if (!['issues', 'workflow_dispatch'].includes(process.env.GITHUB_EVENT_NAME) || event.action !== 'opened' || !isApplication(event.issue)) return;
  const config = JSON.parse(process.env.INVITE_CONFIG || '{}');
  if (!verifyApplication(event, config)) {
    await reply(event.issue, '申请未通过验证。请在 GitHub 头像菜单查看自己的账号名（@ 后面的英文用户名），使用班级邀请链接重新填写这个账号名，再使用同一个 GitHub 账号提交申请。请保留自动生成的申请正文。');
    return;
  }
  try {
    const token = await installationToken(process.env.APP_PRIVATE_KEY);
    const { data: account } = await github(`/user/${event.issue.user.id}`, token);
    if (account.id !== event.issue.user.id || account.login.toLowerCase() !== event.issue.user.login.toLowerCase()) throw Error('GitHub account changed; submit again');
    const login = encodeURIComponent(account.login);
    const membership = await github(`/repos/${targetRepo}/collaborators/${login}`, token, 'GET', undefined, [404]);
    if (membership.status === 204 || account.id === ownerId) {
      await reply(event.issue, `你已拥有班级源码仓库访问权限，可直接[打开仓库](https://github.com/${targetRepo})。`);
      return;
    }
    await github(`/repos/${targetRepo}/collaborators/${login}`, token, 'PUT', { permission: 'push' });
    await reply(event.issue, `仓库邀请已发送，请前往[GitHub 仓库邀请页](${acceptURL})接受邀请。`);
  } catch (error) {
    await reply(event.issue, '自动邀请暂时未完成。请稍后使用班级邀请链接重新提交，或联系班级管理员。', false);
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  run().catch(error => { console.error(error.message); process.exitCode = 1; });
}
