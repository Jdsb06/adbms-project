SELECT count(*), sum(f.payload)
FROM dim_a AS a
JOIN fact AS f ON f.a_id = a.id
JOIN dim_b AS b ON f.b_id = b.id
WHERE a.tag = 'tag17' AND b.tag = 'tag43';
