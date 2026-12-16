import assert from 'node:assert/strict';
import { until } from './chrome.mjs';

export const click = (t, selector) => t.run(`document.querySelector(${JSON.stringify(selector)}).click()`);
export const waitFor = (t, selector) => until(() => t.run(`!!document.querySelector(${JSON.stringify(selector)})`), selector, 10000);

export async function submit(t, fields, form = '#form') {
  await t.run(`(() => {
    for (const [id, value] of Object.entries(${JSON.stringify(fields)})) {
      const input = document.getElementById(id);
      input.value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
    document.querySelector(${JSON.stringify(form)}).requestSubmit();
  })()`);
  await until(() => t.run("!document.querySelector('form[aria-busy]')"), 'processamento do formulário', 35000);
  return t.run(`document.querySelector(${JSON.stringify(form + ' .error')})?.textContent || ''`);
}

export async function register(t, user, newpass, confirm = newpass) {
  await click(t, '[data-show=register]');
  return submit(t, { user, newpass, confirm });
}

export async function signIn(t, user, pass) {
  const error = await submit(t, { user, pass });
  assert.equal(error, '');
  await waitFor(t, '#dock');
}

export async function panel(t) {
  await waitFor(t, '#pass');
  const user = 'testelocal', pass = 'Mesa de testes com quatro janelas!';
  const error = await register(t, user, pass);
  if (error) assert.match(error, /em uso neste navegador/);
  await click(t, '[data-show=login]');
  await signIn(t, user, pass);
  await click(t, '#theme');
  await click(t, '[data-action="navigate|Configurações"]');
  await click(t, '#settings-tab-4');
}

export function editBootstrap(t, url) {
  return t.run(`(() => {
    const input = document.getElementById('p2pHost');
    input.value = ${JSON.stringify(url)};
    input.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('p2pConnect').click();
  })()`);
}
