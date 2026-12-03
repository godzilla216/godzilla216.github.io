const teams = JSON.parse(ASSETS['/teams.json'].body);
const teamById = new Map(teams.map(team => [team.id, team]));
const json = (value, status = 200) => Response.json(value, {
  status,
  headers: {'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'}
});

// Only these ESPN resources can be fetched; visitors cannot supply an upstream URL.
const ratingsCache = new Map();
const ratingsRequests = new Map();
async function handleRatingsData(request, env, path) {
  if (request.method !== 'GET') return json({error: 'Method not allowed.'}, 405);
  const params = new URL(request.url).searchParams;
  const root = 'https://site.api.espn.com/apis';
  let url;
  if (path === '/api/ratings-data/fpi') {
    url = 'https://sports.core.api.espn.com/v2/sports/football/leagues/college-football/seasons/' +
      RATING_SEASON + '/powerindex?limit=1000';
  } else if (path === '/api/ratings-data/standings') {
    const group = params.get('group');
    if (!['80', '81'].includes(group)) return json({error: 'Choose FBS or FCS standings.'}, 400);
    url = root + '/v2/sports/football/college-football/standings?season=' + RATING_SEASON + '&group=' + group;
  } else if (path === '/api/ratings-data/schedule') {
    const team = params.get('team');
    const type = params.get('seasontype');
    if (!teamById.has(team) || !['2', '3'].includes(type)) return json({error: 'Choose a valid team and season type.'}, 400);
    url = root + '/site/v2/sports/football/college-football/teams/' + team +
      '/schedule?season=' + RATING_SEASON + '&seasontype=' + type;
  } else {
    return json({error: 'Not found.'}, 404);
  }
  const cached = ratingsCache.get(url);
  if (params.get('refresh') !== '1' && cached && Date.now() - cached.updatedAt < 3600000) return json(cached.data);
  if (!ratingsRequests.has(url)) {
    const pending = (async () => {
      const response = await (env.RATINGS_FETCH ?? fetch)(url, {
        headers: {Accept: 'application/json'}, signal: AbortSignal.timeout(15000)
      });
      if (!response.ok) throw new Error('ESPN returned HTTP ' + response.status);
      const source = await response.json();
      const fpiSource = path.endsWith('/fpi');
      if (fpiSource ? (!Array.isArray(source.items) || !source.items.length || source.pageCount > 1 ||
          source.items.some(item => Number(item.season) !== RATING_SEASON))
          : Number(source.season?.year) !== RATING_SEASON) throw new Error('The season data is unavailable.');
      // Return the fields used by ratings, rather than large rosters, media, and links.
      const trimStandings = group => ({
        standings: group.standings && {entries: group.standings.entries?.map(entry => ({
          team: {id: entry.team?.id},
          stats: entry.stats?.filter(stat => stat.name === 'overall' || stat.type === 'total')
        }))},
        children: group.children?.map(trimStandings)
      });
      const data = fpiSource ? {pageCount: source.pageCount, items: source.items.map(item => ({
        season: item.season, team: item.team, lastUpdated: item.lastUpdated,
        predictives: item.predictives?.filter(stat => ['fpi', 'fpirank'].includes(stat.name))
      }))} : path.endsWith('/standings') ? {...trimStandings(source), season: source.season}
        : {season: source.season, events: source.events?.map(event => ({
          id: event.id, season: event.season, competitions: event.competitions?.map(competition => ({
            status: {type: {completed: competition.status?.type?.completed}},
            competitors: competition.competitors?.map(team => ({id: team.id, score: team.score}))
          }))
        }))};
      ratingsCache.set(url, {data, updatedAt: Date.now()});
      return data;
    })();
    ratingsRequests.set(url, pending);
  }
  try {
    return json(await ratingsRequests.get(url));
  } catch {
    return json({error: 'Team records and game results are temporarily unavailable.'}, 503);
  } finally {
    ratingsRequests.delete(url);
  }
}

async function handleApi(request, env, path) {
  if (path.startsWith('/api/ratings-data/')) return handleRatingsData(request, env, path);
  const tokenMode = env.BROWSER_VOTERS_ONLY === true;
  const secure = new URL(request.url).protocol === 'https:';
  const cookieName = secure ? '__Host-fan-ballot' : 'fan-ballot';
  const accountId = tokenMode ? null : request.headers.get('oai-authenticated-user-id');
  const guestId = request.headers.get('Cookie')
    ?.split(';').map(cookie => cookie.trim()).find(cookie => cookie.startsWith(cookieName + '='))
    ?.slice(cookieName.length + 1);
  const validGuestId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(guestId ?? '');
  const token = request.headers.get('Authorization')?.match(/^Bearer ([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/)?.[1];
  const voter = tokenMode ? (token && 'guest:' + token) : accountId || (validGuestId && 'guest:' + guestId);

  if (path === '/api/ballot' && request.method === 'GET') {
    if (!voter) {
      if (tokenMode) return json({teams: [], token: crypto.randomUUID()});
      const response = json({teams: []});
      response.headers.set('Set-Cookie',
        cookieName + '=' + crypto.randomUUID() + '; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax' + (secure ? '; Secure' : ''));
      return response;
    }
    const row = await env.DB.prepare('SELECT teams FROM ballots WHERE user_id = ?').bind(voter).first();
    return json({teams: row ? JSON.parse(row.teams) : []});
  }

  if (path === '/api/ballot' && request.method === 'PUT') {
    if (!voter) return json({error: 'Reload the poll to create a voter session before saving.'}, 400);
    const origin = request.headers.get('Origin');
    if (origin && origin !== (tokenMode ? env.ALLOWED_ORIGIN : new URL(request.url).origin)) {
      return json({error: 'Submit the ballot from the poll site.'}, 403);
    }
    if (!request.headers.get('Content-Type')?.toLowerCase().startsWith('application/json')) {
      return json({error: 'Send the ballot as JSON.'}, 415);
    }
    let picks;
    try {
      const body = await request.text();
      if (body.length > 4096) return json({error: 'The ballot is too large.'}, 413);
      picks = JSON.parse(body)?.teams;
    } catch {
      return json({error: 'The ballot could not be read.'}, 400);
    }
    if (!Array.isArray(picks) || picks.length !== 25 || new Set(picks).size !== 25 ||
        !picks.every(id => teamById.has(id))) {
      return json({error: 'Choose 25 different FBS teams.'}, 400);
    }
    await env.DB.prepare(`
      INSERT INTO ballots (user_id, teams) VALUES (?, ?)
      ON CONFLICT(user_id) DO UPDATE SET teams = excluded.teams, updated_at = CURRENT_TIMESTAMP
    `).bind(voter, JSON.stringify(picks)).run();
    return json({teams: picks});
  }

  if (path === '/api/rankings' && request.method === 'GET') {
    const {results} = await env.DB.prepare(`
      SELECT picks.value AS id,
             SUM(25 - picks.key) AS points,
             SUM(picks.key = 0) AS firsts,
             (SELECT COUNT(*) FROM ballots) AS count
      FROM ballots, json_each(ballots.teams) AS picks
      GROUP BY picks.value
    `).all();
    const rankings = results.filter(entry => teamById.has(entry.id))
      .sort((a, b) => b.points - a.points || b.firsts - a.firsts ||
        teamById.get(a.id).name.localeCompare(teamById.get(b.id).name))
      .slice(0, 25)
      .map(({id, points, firsts}) => ({id, points, firsts}));
    return json({count: results[0]?.count ?? 0, rankings});
  }

  if (path === '/api/ballot' || path === '/api/rankings') {
    return json({error: 'Method not allowed.'}, 405);
  }
  return json({error: 'Not found.'}, 404);
}

export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    if (path.startsWith('/api/')) {
      const origin = request.headers.get('Origin');
      const tokenMode = env.BROWSER_VOTERS_ONLY === true;
      if (tokenMode && !env.ALLOWED_ORIGIN) {
        return json({error: 'The poll frontend origin has not been configured.'}, 503);
      }
      if (tokenMode && origin && origin !== env.ALLOWED_ORIGIN) {
        return json({error: 'Submit the ballot from the poll site.'}, 403);
      }
      let response;
      try {
        if (tokenMode && request.method === 'OPTIONS') {
          const method = request.headers.get('Access-Control-Request-Method');
          const headers = (request.headers.get('Access-Control-Request-Headers') || '').toLowerCase().split(',').map(value => value.trim()).filter(Boolean);
          response = !origin || !['GET', 'PUT'].includes(method) || headers.some(name => !['authorization', 'content-type'].includes(name))
            ? json({error: 'Method or headers not allowed.'}, 403)
            : new Response(null, {status: 204});
        } else {
          response = await handleApi(request, env, path);
        }
      } catch (error) {
        console.error('Poll database request failed', error);
        response = json({error: 'The poll database is unavailable. Please try again.'}, 503);
      }
      if (tokenMode) {
        response.headers.set('Vary', 'Origin');
        if (origin === env.ALLOWED_ORIGIN) {
          response.headers.set('Access-Control-Allow-Origin', origin);
          response.headers.set('Access-Control-Allow-Methods', 'GET, PUT, OPTIONS');
          response.headers.set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
          response.headers.set('Access-Control-Max-Age', '600');
        }
      }
      return response;
    }
    const asset = Object.hasOwn(ASSETS, path) && ASSETS[path];
    if (!asset) return new Response('Not found', {status: 404});
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method not allowed', {status: 405});
    }
    const body = asset.binary ? Uint8Array.from(atob(asset.body), value => value.charCodeAt(0)) : asset.body;
    return new Response(request.method === 'HEAD' ? null : body, {
      headers: {
        'Content-Type': asset.type,
        'Cache-Control': asset.binary ? 'public, max-age=86400' : 'no-cache',
        'X-Content-Type-Options': 'nosniff'
      }
    });
  }
};
