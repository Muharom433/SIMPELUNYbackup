// Server-side proxy for WA Broadcast API (keeps WA_API_KEY secret on Netlify)
export const handler = async (event) => {
  const WA_API_URL = (process.env.WA_API_URL || 'https://wa-api.vokasiuny.my.id').replace(/\/$/, '');
  const WA_API_KEY = process.env.WA_API_KEY || '';

  const targetPath = event.queryStringParameters?.path || '';
  if (!targetPath.startsWith('/api/')) {
    return {
      statusCode: 400,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ detail: 'Invalid path' }),
    };
  }

  try {
    const headers = {
      'X-Api-Key': WA_API_KEY,
    };
    if (event.headers['content-type']) {
      headers['Content-Type'] = event.headers['content-type'];
    }

    const res = await fetch(`${WA_API_URL}${targetPath}`, {
      method: event.httpMethod,
      headers,
      body: event.httpMethod !== 'GET' && event.httpMethod !== 'HEAD' ? event.body : undefined,
    });

    const text = await res.text();
    return {
      statusCode: res.status,
      headers: {
        'Content-Type': res.headers.get('content-type') || 'application/json',
      },
      body: text,
    };
  } catch (err) {
    return {
      statusCode: 502,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ detail: err.message || 'Proxy error' }),
    };
  }
};
