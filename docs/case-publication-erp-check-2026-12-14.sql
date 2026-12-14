-- Первичная сверка публикаций дел. Только чтение, MySQL 8.0.21+, один CSV.
-- В json_array передать по одному значению на материал в порядке файла.
-- Пример с вымышленными номерами: json_array('000001_1', null, '000001_2').
-- Сохранять повторы, ведущие нули и суффиксы. Для пустого номера передать null.
-- Пустой массив по умолчанию даёт ноль строк. Значения передавать как параметры
-- или безопасные строковые литералы после проверки формата.
WITH requested AS (
	SELECT
		j.item,
		j.project_number,
		count(*) over (partition by cast(j.project_number as binary)) occurrences
	FROM
		json_table(
			json_array(/* project_numbers */),
			'$[*]' columns (
				item for ordinality,
				project_number text path '$' error on error
			)
		) j
), matched AS (
	SELECT
		r.item,
		count(d.id) match_count,
		case when count(d.id) = 1 then min(d.id) end deal_id
	FROM
		requested r
		left join actumdata.deals d
			on
				r.project_number is not null
				and char_length(trim(r.project_number)) > 0
				and d.deal_str = cast(r.project_number as binary)
	GROUP BY r.item
), batch_groups AS (
	SELECT distinct d.article_cms_id
	FROM
		matched m
		inner join actumdata.deals d on d.id = m.deal_id
	WHERE d.article_cms_id is not null
), group_usage AS (
	SELECT
		d.article_cms_id,
		count(*) deals_with_group
	FROM
		actumdata.deals d
		inner join batch_groups b on b.article_cms_id = d.article_cms_id
	GROUP BY d.article_cms_id
)
SELECT
	r.item,
	r.project_number,
	case
		when r.project_number is null or char_length(trim(r.project_number)) = 0 then 'missing_number'
		when r.occurrences > 1 then 'duplicate_input'
		when m.match_count = 0 then 'not_found'
		when m.match_count > 1 then 'ambiguous'
		when g.deals_with_group > 1 then 'shared_group'
		else 'unique_match'
	end identity_check,
	m.match_count,
	g.deals_with_group,
	d.id deal_id,
	d.lawyerid lawyer_id,
	d.article_cms_id article_id,
	d.article_state,
	d.article_sync_revision,
	d.article_submitted_at,
	d.article_submitted_by is not null has_submitter,
	d.article_state_changed_at,
	d.article_state_changed_by is not null has_state_actor,
	d.article_editorial_round_id,
	d.article_editorial_decision_id,
	d.article_operation is not null has_operation_data,
	coalesce(json_contains_path(d.article_operation, 'one', '$.command'), 0) has_operation,
	json_length(d.article_operation) operation_keys,
	d.article_operation ->> '$.lastFinalization.kind' last_kind,
	d.article_operation ->> '$.lastFinalization.outcome' last_outcome,
	d.article_operation ->> '$.lastFinalization.source.system' last_system,
	d.article_operation ->> '$.lastFinalization.source.dealId' last_deal_id,
	d.article_operation ->> '$.lastFinalization.articleId' last_article_id,
	d.article_operation ->> '$.lastFinalization.version' last_version,
	d.article_recovery_attempts,
	d.article_recovery_next_at,
	d.article_recovery_lease_id is not null has_recovery_lease,
	d.article_recovery_lease_until,
	wt.practiceid practice_id,
	wt.serviceid service_id,
	wt.problemid problem_id,
	d.updated_at,
	@@global.read_only server_read_only
FROM
	requested r
	inner join matched m on m.item = r.item
	left join actumdata.deals d on d.id = m.deal_id
	left join group_usage g on g.article_cms_id = d.article_cms_id
	left join actumdata.addendums wt
		on
			wt.id = d.addendumid
			and wt.function_type = 'work_terms'
			and wt.voided_at is null
ORDER BY r.item;
