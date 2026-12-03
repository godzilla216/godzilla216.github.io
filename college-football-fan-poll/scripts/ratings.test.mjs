import assert from 'node:assert/strict';
import {test} from 'node:test';
import {calculateTeamRating, collectRecords, collectFpi, completedGames, describeRating, loadRatings,
  parseRecord, RATING_SEASON, RATINGS_CACHE_KEY} from '../app/ratings.js';

const game = (id, result = 1, margin = 7) => ({id, opponentId: id, result, margin});
const records = entries => new Map(entries.map(([id, summary]) => [id, parseRecord(summary)]));
const standings = entries => ({season: {year: RATING_SEASON}, children: [{standings: {
  entries: entries.map(([id, summary]) => ({team: {id}, stats: [
    {name: 'vs. conf.', displayValue: '0-8'}, {name: 'overall', displayValue: summary}
  ]}))
}}]});
const fpiData = (id = '2005', value = 12, rank = 25, season = RATING_SEASON) => ({pageCount: 1, items: [{
  season, team: {$ref: 'https://sports.core.api.espn.com/v2/sports/football/leagues/college-football/seasons/' + season + '/teams/' + id},
  lastUpdated: '2026-11-24T09:00Z', predictives: [{name: 'fpi', value}, {name: 'fpirank', value: rank}]
}]});
const event = (id, own, opponent, points, against, completed = true) => ({
  id, season: {year: RATING_SEASON}, competitions: [{status: {type: {completed}}, competitors: [
    {id: own, score: {value: points}}, {id: opponent, score: String(against)}
  ]}]
});

test('records use overall season totals and handle nested conferences, ties, and invalid data', () => {
  assert.deepEqual(parseRecord(' 8-2-1 '), {wins: 8, losses: 2, ties: 1, played: 11, summary: '8-2-1'});
  assert.equal(parseRecord('missing'), null);
  assert.equal(parseRecord(undefined), null);
  assert.equal(collectRecords(standings([['a', '8-2']])).get('a').summary, '8-2');
});

test('FPI parser uses season-specific team IDs, preserves zero and negative ratings, and rejects incomplete data', () => {
  assert.deepEqual(collectFpi(fpiData()).get('2005'), {value: 12, rank: 25, updatedAt: '2026-11-24T09:00Z'});
  assert.equal(collectFpi(fpiData('2005', 0)).get('2005').value, 0);
  assert.equal(collectFpi(fpiData('2005', -19.7)).get('2005').value, -19.7);
  for (const data of [fpiData('2005', null), fpiData('2005', NaN), fpiData('2005', 12, 25, 2025),
    {...fpiData(), pageCount: 2}, {}]) assert.equal(collectFpi(data).size, 0);
  const mismatch = fpiData();
  mismatch.items[0].season = 2025;
  assert.equal(collectFpi(mismatch).size, 0);
});

test('FPI contributes 20% to stars, scales negative and zero values, and caps extreme ratings', () => {
  const record = parseRecord('1-0');
  const games = [game('b')];
  const opponents = records([['b', '8-2']]);
  const rate = value => calculateTeamRating(record, games, opponents, {value, rank: 10});
  const low = rate(-20);
  const high = rate(20);
  assert.ok(high.stars > low.stars);
  assert.equal(rate(0).fpiScore, 0.5, 'zero is a real FPI rating, not missing data');
  assert.equal(rate(-30).fpiScore, 0);
  assert.equal(rate(30).fpiScore, 1);
  assert.equal(rate(-300).stars, rate(-30).stars);
  assert.equal(rate(300).stars, rate(30).stars);
  const expected = Math.round((1 + 4 * (0.4 * high.winPct + 0.25 * high.opponentWinPct +
    0.15 * high.strongPerformance + 0.2 * high.fpiScore)) * 10) / 10;
  assert.equal(high.stars, expected);
  assert.match(describeRating(high, record), /ESPN FPI: \+20\.0, ranked 10/);
  const fallback = calculateTeamRating(record, games, opponents);
  assert.equal(fallback.fpiScore, null);
  assert.match(describeRating(fallback, record), /FPI unavailable.*original 50\/30\/20/);
});

test('only completed games in the requested season with valid scores are used, without duplicates', () => {
  const valid = event('g1', 'a', 'b', 28, 14);
  const priorSeason = {...event('old', 'a', 'b', 14, 28), season: {year: RATING_SEASON - 1}};
  const data = {season: {year: RATING_SEASON}, events: [valid, valid, priorSeason,
    event('future', 'a', 'b', 0, 0, false), event('missing', 'a', 'b', null, 7)]};
  assert.deepEqual(completedGames(data, 'a'), [{id: 'g1', opponentId: 'b', result: 1, margin: 14}]);
  assert.throws(() => completedGames({...data, season: {year: RATING_SEASON - 1}}, 'a'), /not for/);
});

test('equal records earn more stars against stronger opposition', () => {
  const record = parseRecord('1-0');
  const games = [game('b')];
  const weak = calculateTeamRating(record, games, records([['b', '1-9']]));
  const strong = calculateTeamRating(record, games, records([['b', '8-2']]));
  assert.ok(strong.stars > weak.stars);
  assert.equal(strong.strongGames, 1);
  assert.equal(weak.strongGames, 0);
  assert.equal(weak.strongPerformance, 0.5);
  assert.ok(strong.stars <= 5 && weak.stars >= 1);
});

test('opponent strength excludes all head-to-head games, including rematches', () => {
  const result = calculateTeamRating(parseRecord('1-1'), [game('b', 1), game('b', 0, -7)], records([['b', '3-2']]));
  assert.equal(result.opponentWinPct, 2 / 3);
  assert.equal(result.strongGames, 2);
  assert.equal(result.strongWins, 1);
  assert.equal(result.strongLosses, 1);
});

test('strong opponents require three other games; no other games is neutral', () => {
  const early = calculateTeamRating(parseRecord('1-0'), [game('b')], records([['b', '2-1']]));
  assert.equal(early.strongGames, 0);
  const first = calculateTeamRating(parseRecord('1-0'), [game('b')], records([['b', '0-1']]));
  assert.equal(first.opponentWinPct, 0.5);
  assert.equal(first.strongPerformance, 0.5);
});

test('wins and close losses against strong teams improve performance, and margin is capped', () => {
  const opposition = records([['b', '9-1'], ['c', '1-9']]);
  const record = parseRecord('1-1');
  const strongWin = calculateTeamRating(record, [game('b', 1), game('c', 0, -7)], opposition);
  const strongLoss = calculateTeamRating(record, [game('b', 0, -7), game('c', 1)], opposition);
  assert.ok(strongWin.stars > strongLoss.stars);
  const close = calculateTeamRating(parseRecord('0-1'), [game('b', 0, -1)], opposition);
  const big = calculateTeamRating(parseRecord('0-1'), [game('b', 0, -21)], opposition);
  const huge = calculateTeamRating(parseRecord('0-1'), [game('b', 0, -70)], opposition);
  assert.ok(close.strongPerformance > big.strongPerformance);
  assert.equal(big.stars, huge.stars);
  assert.match(describeRating(strongWin, record), /Against strong opponents: 1-0/);
});

test('ties count as half a win; missing and inconsistent data never receive invented stars', () => {
  const result = calculateTeamRating(parseRecord('0-0-1'), [game('b', 0.5, 0)], records([['b', '3-0-1']]));
  assert.equal(result.winPct, 0.5);
  assert.equal(result.strongPerformance, 0.5);
  assert.equal(calculateTeamRating(parseRecord('1-0'), [], new Map()), null);
  assert.equal(calculateTeamRating(parseRecord('1-0'), [game('missing')], new Map()), null);
  assert.equal(calculateTeamRating(parseRecord('0-1'), [game('b')], records([['b', '3-1']])), null);
  assert.equal(calculateTeamRating(parseRecord('0-0'), [], new Map()), null);
  assert.equal(calculateTeamRating(parseRecord('1-0'), [game('b')], records([['b', '3-0']])), null);
});

test('live loader includes FCS records, caches complete ratings, and refreshes on request', async () => {
  const entries = new Map();
  const storage = {getItem: key => entries.get(key) ?? null, setItem: (key, value) => entries.set(key, value)};
  let requests = 0;
  const fetchImpl = async url => {
    requests++;
    const parsed = new URL(url);
    if (parsed.pathname.endsWith('/powerindex')) return Response.json(fpiData());
    const data = parsed.pathname.endsWith('/standings')
      ? standings(parsed.searchParams.get('group') === '80' ? [['2005', '1-0']] : [['fcs', '3-1']])
      : {season: {year: RATING_SEASON}, events: [event('g', '2005', 'fcs', 21, 14)]};
    return Response.json(data);
  };
  const updates = [];
  const onUpdate = data => updates.push({...data});
  await loadRatings(['2005'], {fetchImpl, storage, onUpdate, now: 100000});
  assert.equal(requests, 4);
  assert.equal(updates.at(-1).ratings.get('2005').strongGames, 1);
  assert.equal(updates.at(-1).ratings.get('2005').fpi.value, 12);
  assert.equal(updates.at(-1).fpiMissing, 0);
  assert.ok(entries.has(RATINGS_CACHE_KEY));
  await loadRatings(['2005'], {fetchImpl, storage, onUpdate, now: 100001});
  assert.equal(requests, 4, 'fresh cache avoids all network requests');
  assert.equal(updates.at(-1).ratings.get('2005').fpi.value, 12, 'cached stars retain the FPI component');
  assert.equal(updates.at(-1).updatedAt, 100000);
  await loadRatings(['2005'], {fetchImpl, storage, now: 100002, force: true});
  assert.equal(requests, 8, 'Refresh ratings bypasses the cache');
  await loadRatings(['2005'], {fetchImpl, storage, now: 100002 + 3600001});
  assert.equal(requests, 12, 'hour-old data is fetched again');
});

test('unavailable FPI preserves resume ratings, labels the fallback, and retries on the next load', async () => {
  let last;
  let fpiRequests = 0;
  const storage = {getItem: () => null, setItem: () => assert.fail('missing FPI must not lock in a fallback cache')};
  const fetchImpl = async url => {
    if (url.includes('/powerindex')) { fpiRequests++; return new Response('offline', {status: 503}); }
    if (url.includes('/standings')) return Response.json(standings([['2005', '1-0'], ['b', '3-1']]));
    return Response.json({season: {year: RATING_SEASON}, events: [event('g', '2005', 'b', 21, 14)]});
  };
  await loadRatings(['2005'], {fetchImpl, storage, onUpdate: data => last = data});
  assert.equal(fpiRequests, 2, 'transient source errors are retried once');
  assert.equal(last.failures, 0);
  assert.equal(last.fpiMissing, 1);
  assert.equal(last.ratings.get('2005').fpi, null);
  assert.ok(last.ratings.get('2005').stars >= 1);
});

test('failed schedules are unavailable, cannot poison the cache, and do not block other teams', async () => {
  let last;
  const storage = {getItem: () => null, setItem: () => assert.fail('incomplete data must not be cached')};
  const fetchImpl = async url => {
    if (url.includes('/standings')) return Response.json(standings([['a', '1-0'], ['b', '0-0'], ['c', '4-1']]));
    return new Response('unavailable', {status: 503});
  };
  await loadRatings(['a', 'b'], {fetchImpl, storage, onUpdate: data => last = data});
  assert.equal(last.completed, 2);
  assert.equal(last.failures, 1);
  assert.equal(last.ratings.get('a'), null);
  assert.equal(last.records.get('b').played, 0);
});

test('postseason is merged once; blocked browser storage does not prevent live ratings', async () => {
  const storage = {getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); }};
  let last;
  const fetchImpl = async url => {
    if (url.includes('/standings')) return Response.json(standings([['a', '2-0'], ['b', '4-1'], ['c', '3-1']]));
    const regular = event('reg', 'a', 'b', 28, 21);
    const events = url.includes('seasontype=3') ? [regular, event('bowl', 'a', 'c', 21, 14)] : [regular];
    return Response.json({season: {year: RATING_SEASON}, events});
  };
  await loadRatings(['a'], {fetchImpl, storage, onUpdate: data => last = data});
  assert.equal(last.failures, 0);
  assert.equal(last.ratings.get('a').strongGames, 2);
});
