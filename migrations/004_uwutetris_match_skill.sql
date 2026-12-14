-- Skill for online matches (see 003_uwugames_matchmaking.sql): where a browser
-- stands among everyone on the Tetris Game leaderboard, as a percentile from
-- 0 (lowest) to 1 (best). Paste into the Supabase SQL editor and run once,
-- after 001 and 003. Safe to run again.
--
-- Worked out from this client_key's own submitted games only: the best score
-- among the games it started (uwutetris_games.client_key) that went on the
-- leaderboard, against every name's best score (uwutetris_leaderboard_best).
-- Ties count half. A browser with no leaderboard games is null (unrated).
-- Called by main-site/api/_lib/skill.js with the service role key.

create or replace function uwutetris_match_skill(p_client_key text)
returns real
language sql
stable
as $$
  with mine as (
    select max(l.score) as best
    from uwutetris_leaderboard l
    join uwutetris_games g on g.id = l.game_id
    where g.client_key = p_client_key
  )
  select case
    when mine.best is null then null
    else (
      (count(*) filter (where b.score < mine.best)
        + 0.5 * count(*) filter (where b.score = mine.best))
      / nullif(count(*), 0)
    )::real
  end
  from mine
  left join uwutetris_leaderboard_best b on true
  group by mine.best;
$$;

revoke all on function uwutetris_match_skill(text) from public, anon, authenticated;
grant execute on function uwutetris_match_skill(text) to service_role;
