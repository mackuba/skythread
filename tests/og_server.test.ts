import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { createRequestHandler } from '../scripts/og_server';

const HTML = '<!DOCTYPE html>\n<html><head>\n  <meta charset="UTF-8">\n  <title>Skythread</title>\n</head><body><script src="dist/skythread.js"></script></body></html>';
const NOINDEX_HTML = HTML.replace('<meta charset="UTF-8">', '<meta charset="UTF-8">\n  <meta name="robots" content="noindex, nofollow">');
const CHROME = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';
const DID = 'did:plc:alice';
const URI = `at://${DID}/app.bsky.feed.post/3abc`;

function request(query = '', userAgent: string | undefined = 'ExampleBot/1.0', method = 'GET', path = '/') {
  return new Request(`http://localhost${path}${query}`, {
    method,
    headers: userAgent === undefined ? {} : { 'User-Agent': userAgent }
  });
}

function postResponse(text = 'Hello\nworld', handle = 'alice.example') {
  return Response.json({ posts: [{ uri: URI, author: { handle }, record: { text } }] });
}

async function metadata(response: Response) {
  const html = await response.text();
  const document = new JSDOM(html).window.document;

  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8');
  expect(response.headers.get('vary')).toBe('User-Agent');

  expect(document.querySelector('meta[charset]')!.nextElementSibling!.outerHTML).toBe('<meta name="robots" content="noindex, nofollow">');
  expect(document.title).toBe('Skythread');
  expect(document.querySelectorAll('script')).toHaveLength(1);

  return {
    html,
    title: document.querySelector('meta[property="og:title"]')?.getAttribute('content'),
    description: document.querySelector('meta[property="og:description"]')?.getAttribute('content'),
    document
  };
}

describe('fast paths', () => {
  test.each(['/', '/index.html'])('%s without params returns unchanged HTML synchronously', async (path) => {
    const fetchAPI = mock(() => Promise.reject(new Error('Unexpected API request')));
    const handle = createRequestHandler(HTML, { fetch: fetchAPI });

    for (const query of ['', '?']) {
      const response = handle(request(query, undefined, 'GET', path));
      expect(response).toBeInstanceOf(Response);
      expect(await (response as Response).text()).toBe(HTML);
    }

    expect(fetchAPI).not.toHaveBeenCalled();
  });

  test.each([
    CHROME,
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:145.0) Gecko/20100101 Firefox/145.0',
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1',
    `${CHROME} Edg/141.0.0.0`,
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/145.0 Mobile/15E148 Safari/605.1.15'
  ])('browser-like user agents have a synchronous fast path: %s', async (userAgent) => {
    const fetchAPI = mock(() => Promise.reject(new Error('Unexpected API request')));
    const handle = createRequestHandler(HTML, { fetch: fetchAPI });

    for (const query of ['?q=https://bsky.app/profile/alice.example/post/3abc', '?hash=hello', '?page=search&mode=likes']) {
      const response = handle(request(query, userAgent));
      expect(response).toBeInstanceOf(Response);
      expect(await (response as Response).text()).toBe(NOINDEX_HTML);
    }

    expect(fetchAPI).not.toHaveBeenCalled();
  });

  test.each([
    'Googlebot', `${CHROME} Googlebot/2.1`, `${CHROME} HeadlessChrome/141.0.0.0`,
    `${CHROME} facebookexternalhit/1.1`, `${CHROME} ChatGPT-User/1.0`, 'curl/8.0', '', undefined,
    'Mastodon/4.4.21 (http.rb/5.3.1; +https://mastodon.top/)',
    'Misskey/2025.4.7 (https://mecha.garden/)',
    'http.rb/5.1.1 (Mastodon/4.2.20; +https://retro.social/)',
    'python-requests/2.32.5', 'node-fetch', 'Go-http-client/1.1', 'curl/8.5.0',
    'Mozilla/5.0 (compatible; CensysInspect/1.1; +https://about.censys.io/)',
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15 (Applebot/0.1; +http://www.apple.com/go/applebot)',
    'Mozilla/5.0 (compatible; InternetMeasurement/1.0; +https://internet-measurement.com/)',
    'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Claude-User/1.0; +claude-user@anthropic.com)',
    'Mozilla/5.0 (compatible; Baiduspider/2.0; +http://www.baidu.com/search/spider.html)',
    'Mozilla/5.0 (compatible; feedback@bytedance.com)'
  ])('bots and non-browser user agents get metadata: %s', async (userAgent) => {
    const handle = createRequestHandler(HTML);

    // Pass a Request directly so undefined represents a missing UA, not the helper's default.
    const response = await handle(new Request('http://localhost/?hash=bun', {
      headers: userAgent === undefined ? {} : { 'User-Agent': userAgent }
    }));

    expect((await metadata(response)).description).toBe('Posts tagged with #bun');
  });

  test.each(['/', '/index.html'])('HEAD at %s returns headers without fetching', async (path) => {
    const fetchAPI = mock(() => Promise.reject(new Error('Unexpected API request')));
    const handle = createRequestHandler(HTML, { fetch: fetchAPI });

    for (const query of ['', '?author=alice.example&post=3abc']) {
      const response = await handle(request(query, 'UptimeRobot', 'HEAD', path));
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8');
      expect(response.headers.get('vary')).toBe('User-Agent');
      expect(response.body).toBeNull();
    }

    expect(fetchAPI).not.toHaveBeenCalled();
  });

  test('rejects other paths and methods without fetching', async () => {
    const fetchAPI = mock(() => Promise.reject(new Error('Unexpected API request')));
    const handle = createRequestHandler(HTML, { fetch: fetchAPI });

    for (const path of ['/index.html/', '/dist/skythread.js', '/api', '//']) {
      expect((await handle(request('', CHROME, 'GET', path))).status).toBe(404);
    }

    for (const method of ['POST', 'PUT', 'DELETE', 'OPTIONS']) {
      const response = await handle(request('?hash=bun', CHROME, method));
      expect(response.status).toBe(405);
      expect(response.headers.get('allow')).toBe('GET, HEAD');
    }

    expect(fetchAPI).not.toHaveBeenCalled();
  });
});

describe('metadata', () => {
  test('for hash=, escapes hashtag attributes and inserts og:description after the title', async () => {
    const hashtag = 'bun"/><script>alert(\'x\')</script>&🐰';
    const response = await createRequestHandler(HTML)(request(`?${new URLSearchParams({ hash: hashtag })}`));
    const result = await metadata(response);

    expect(result.title).toBeUndefined();
    expect(result.description).toBe(`Posts tagged with #${hashtag}`);
    expect(result.html).toContain('<title>Skythread</title>\n  <meta property="og:description"');
    expect(result.document.querySelectorAll('meta')).toHaveLength(3);
  });

  test.each([
    ['notif', '', 'Replies & Mentions'],
    ['posting_stats', '', 'Bluesky posting statistics'],
    ['like_stats', '', 'Like statistics'],
    ['search', '', 'Timeline search'],
    ['search', '&mode=likes', 'Archive search']
  ])('for page=%s%s, adds a fixed page title', async (page, extra, expected) => {
    const fetchAPI = mock(() => Promise.reject(new Error('Unexpected API request')));
    const response = await createRequestHandler(HTML, { fetch: fetchAPI })(request(`?page=${page}${extra}`));
    const result = await metadata(response);

    expect(result.title).toBeUndefined();
    expect(result.description).toBe(expected);
    expect(fetchAPI).not.toHaveBeenCalled();
  });

  test.each(['/', '/index.html'])('for author + post at %s, resolves the handle and loads post record data', async (path) => {
    const calls: { url: URL, init: RequestInit }[] = [];
    const fetchAPI = mock((url: URL, init: RequestInit) => {
      calls.push({ url, init });
      return Promise.resolve(calls.length == 1 ? Response.json({ did: DID }) : postResponse());
    });

    const handle = createRequestHandler(HTML, { fetch: fetchAPI });

    const browser = handle(request('?author=alice.example&post=3abc', CHROME, 'GET', path));
    expect(browser).toBeInstanceOf(Response);
    expect(await (browser as Response).text()).toBe(NOINDEX_HTML);
    expect(fetchAPI).not.toHaveBeenCalled();

    const response = await handle(request('?author=alice.example&post=3abc', undefined, 'GET', path));
    const result = await metadata(response);
    expect(result.title).toBe('Skythread • Post by @alice.example');
    expect(result.description).toBe('Hello world');

    expect(calls).toHaveLength(2);
    expect(calls[0].url.origin).toBe('https://public.api.bsky.app');
    expect(calls[0].url.pathname).toBe('/xrpc/com.atproto.identity.resolveHandle');
    expect(calls[0].url.searchParams.get('handle')).toBe('alice.example');
    expect(calls[1].url.origin).toBe('https://public.api.bsky.app');
    expect(calls[1].url.pathname).toBe('/xrpc/app.bsky.feed.getPosts');
    expect(calls[1].url.searchParams.getAll('uris')).toEqual([URI]);
    expect(calls[0].init.signal).toBe(calls[1].init.signal);
    expect(calls[0].init.redirect).toBe('error');
  });

  test.each([
    `?author=${DID}&post=3abc`,
    `?q=${encodeURIComponent(`https://bsky.app/profile/${DID}/post/3abc?foo=bar`)}`,
    `?q=${encodeURIComponent(URI)}`,
    `?q=${encodeURIComponent('https://bsky.app/profile/did%3Aplc%3Aalice/post/3abc')}`
  ])('skips resolution for author= in DID form: %s', async (query) => {
    const fetchAPI = mock((url: URL) => {
      expect(url.searchParams.get('uris')).toBe(URI);
      return Promise.resolve(postResponse());
    });

    const result = await metadata(await createRequestHandler(HTML, { fetch: fetchAPI })(request(query)));

    expect(result.description).toBe('Hello world');
    expect(fetchAPI).toHaveBeenCalledTimes(1);
  });

  test.each(['q', 'quotes'])('for %s=, parses the URL and resolves the author', async (key) => {
    const fetchAPI = mock((url: URL) => Promise.resolve(
      url.searchParams.has('handle') ? Response.json({ did: DID }) : postResponse()
    ));

    const query = new URLSearchParams({ [key]: 'https://bsky.app/profile/alice.example/post/3abc' });
    const result = await metadata(await createRequestHandler(HTML, { fetch: fetchAPI })(request(`?${query}`)));

    if (key == 'quotes') {
      expect(result.title).toBe(undefined);
      expect(result.description).toBe('Quotes of: "Hello world"');
    } else {
      expect(result.title).toBe('Skythread • Post by @alice.example');
      expect(result.description).toBe('Hello world');
    }

    expect(fetchAPI).toHaveBeenCalledTimes(2);
  });

  test.each(['q', 'quotes'])('for %s=, escapes post text and author handle', async (key) => {
    const text = 'A "quote" & <script>bad()</script>\r\nnext\rline\nlast\u2028end';
    const handle = 'alice" onload="bad()"><script>';

    const fetchAPI = mock(() => Promise.resolve(postResponse(text, handle)));
    const result = await metadata(await createRequestHandler(HTML, { fetch: fetchAPI })(
      request(`?${new URLSearchParams({ [key]: URI })}`))
    );

    const flattenedText = 'A "quote" & <script>bad()</script> next line last end';

    if (key == 'quotes') {
      expect(result.title).toBe(undefined);
      expect(result.description).toBe(`Quotes of: "${flattenedText}"`);
      expect(result.document.querySelectorAll('meta')).toHaveLength(3);
    } else {
      expect(result.title).toBe(`Skythread • Post by @${handle}`);
      expect(result.description).toBe(flattenedText);
      expect(result.document.querySelectorAll('meta')).toHaveLength(4);
    }

    expect(result.document.querySelectorAll('[onload]')).toHaveLength(0);
  });

  test('follows frontend route precedence and last-value-wins semantics', async () => {
    const fetchAPI = mock(() => Promise.resolve(postResponse()));
    const handle = createRequestHandler(HTML, { fetch: fetchAPI });
    const result = await metadata(await handle(
      request(`?q=${encodeURIComponent(URI)}&author=other&post=other&quotes=bad&hash=other&page=notif`)
    ));

    expect(result.description).toBe('Hello world');
    expect((await metadata(await handle(request('?hash=first&hash=last&page=notif')))).description).toBe('Posts tagged with #last');
    expect(await (await handle(request('?hash=bun&hash='))).text()).toBe(NOINDEX_HTML);
  });
});

describe('fallbacks', () => {
  let errorSpy: ReturnType<typeof spyOn>;

  beforeEach(() => {
    errorSpy = spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    errorSpy.mockRestore();
  });

  test.each([
    '?tracking=1', '?page=unknown', '?page=__proto__', '?author=alice.example',
    '?q=not-a-url', '?q=javascript:alert(1)', '?q=at://did:plc:alice/app.bsky.actor.profile/self',
    '?quotes=https://bsky.app/profile/alice.example', '?author=alice.example&post=bad/key'
  ])('unrecognized or invalid queries return noindex HTML: %s', async (query) => {
    const fetchAPI = mock(() => Promise.reject(new Error('Unexpected API request')));
    const response = await createRequestHandler(HTML, { fetch: fetchAPI })(request(query));

    expect(await response.text()).toBe(NOINDEX_HTML);
    expect(fetchAPI).not.toHaveBeenCalled();
  });

  test.each([
    () => Promise.reject(new Error('Network failed')),
    () => Promise.resolve(new Response('Unavailable', { status: 503 })),
    () => Promise.resolve(new Response('not JSON')),
    () => Promise.resolve(Response.json(null)),
    () => Promise.resolve(Response.json({})),
    () => Promise.resolve(Response.json({ did: 'invalid' }))
  ])('resolution failures return noindex HTML', async (fetchAPI) => {
    const response = await createRequestHandler(HTML, { fetch: fetchAPI })(request('?author=alice.example&post=3abc'));
    expect(await response.text()).toBe(NOINDEX_HTML);
  });

  test.each([
    () => Promise.reject(new Error('Network failed')),
    () => Promise.resolve(new Response('Unavailable', { status: 429 })),
    () => Promise.resolve(new Response('not JSON')),
    () => Promise.resolve(Response.json(null)),
    () => Promise.resolve(Response.json({ posts: [] })),
    () => Promise.resolve(Response.json({ posts: [{}] })),
    () => Promise.resolve(Response.json({ posts: [{ author: { handle: 'alice.example' }, record: { text: 123 } }] }))
  ])('post failures return noindex HTML', async (fetchAPI) => {
    const response = await createRequestHandler(HTML, { fetch: fetchAPI })(request(`?author=${DID}&post=3abc`));
    expect(await response.text()).toBe(NOINDEX_HTML);
  });

  test('empty post text is valid', async () => {
    const response = await createRequestHandler(HTML, { fetch: () => Promise.resolve(postResponse('')) })(
      request(`?author=${DID}&post=3abc`)
    );

    expect((await metadata(response)).description).toBe('');
  });

  test('missing title throws an error', () => {
    const html = HTML.replace('<title>Skythread</title>', '');
    expect(() => createRequestHandler(html)).toThrow('Invalid HTML - missing </title>');
  });

  test('missing charset throws an error', () => {
    const html = HTML.replace('<meta charset="UTF-8">', '');
    expect(() => createRequestHandler(html)).toThrow('Invalid HTML - missing <meta charset="UTF-8">');
  });

  test('a shared timeout aborts both fetches and returns noindex HTML', async () => {
    const signals: AbortSignal[] = [];
    const fetchAPI = mock((_url: URL, init: RequestInit) => {
      const signal = init.signal!;
      signals.push(signal);

      return new Promise<Response>((resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        if (signals.length == 1) {
          setTimeout(() => resolve(Response.json({ did: DID })), 20);
        }
      });
    });

    const started = performance.now();
    const response = await createRequestHandler(HTML, { fetch: fetchAPI, timeoutMs: 80 })(
      request('?author=alice.example&post=3abc')
    );

    expect(await response.text()).toBe(NOINDEX_HTML);
    expect(performance.now() - started).toBeLessThan(1000);
    expect(signals).toHaveLength(2);
    expect(signals[0]).toBe(signals[1]);
    expect(signals[1].aborted).toBe(true);
  });

  test('native fetch also times out while reading a stalled response body', async () => {
    const upstream = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: () => new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"posts":['));
          // Keep the JSON body open indefinitely, even after headers arrive.
        }
      }))
    });

    try {
      const started = performance.now();
      const handle = createRequestHandler(HTML, {
        fetch: (_url, init) => fetch(upstream.url, init),
        timeoutMs: 80
      });

      const response = await handle(request(`?author=${DID}&post=3abc`));

      expect(await response.text()).toBe(NOINDEX_HTML);
      expect(performance.now() - started).toBeLessThan(1000);
    } finally {
      await upstream.stop(true);
    }
  });
});
