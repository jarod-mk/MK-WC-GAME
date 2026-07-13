import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-student-token",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const url = Deno.env.get("SUPABASE_URL") || "";
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
const admin = createClient(url, serviceKey);

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

async function sha256(value: string) {
  const bytes = new TextEncoder().encode(value);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash)).map(b => b.toString(16).padStart(2, "0")).join("");
}

async function pinHash(classroomId: string, code: string, pin: string) {
  const pepper = Deno.env.get("PIN_PEPPER") || serviceKey.slice(-24);
  return sha256(`${pepper}:${classroomId}:${code}:${pin}`);
}

async function tokenHash(token: string) {
  const pepper = Deno.env.get("PIN_PEPPER") || serviceKey.slice(-24);
  return sha256(`${pepper}:student-session:${token}`);
}

function cleanStudent(student: any) {
  const { pin_hash: _pin, ...rest } = student || {};
  return rest;
}

async function requireStudent(req: Request, body: any) {
  const token = req.headers.get("x-student-token") || body.session_token || body.token || "";
  if (!token) throw new Error("STUDENT_LOGIN_REQUIRED");
  const hash = await tokenHash(token);
  const { data: session, error } = await admin
    .from("student_sessions")
    .select("*, students(*)")
    .eq("token_hash", hash)
    .gt("expires_at", new Date().toISOString())
    .maybeSingle();
  if (error || !session?.students?.active) throw new Error("STUDENT_LOGIN_REQUIRED");
  await admin.from("student_sessions").update({ last_seen_at: new Date().toISOString() }).eq("id", session.id);
  return { session, student: session.students };
}

async function studentDashboard(student: any) {
  const { data: targets, error: targetError } = await admin
    .from("assignment_targets")
    .select("assignment_id")
    .eq("student_id", student.id);
  if (targetError) throw targetError;
  const ids = (targets || []).map(t => t.assignment_id);
  let assignments: any[] = [];
  if (ids.length) {
    const { data, error } = await admin
      .from("assignments")
      .select("*")
      .in("id", ids)
      .eq("active", true)
      .order("due_at", { ascending: true });
    if (error) throw error;
    assignments = data || [];
  }
  const { data: results, error: resultError } = await admin
    .from("assignment_results")
    .select("*")
    .eq("student_id", student.id)
    .order("last_completed_at", { ascending: false });
  if (resultError) throw resultError;
  const { data: stepProgress, error: stepError } = await admin
    .from("assignment_step_progress")
    .select("*")
    .eq("student_id", student.id)
    .order("updated_at", { ascending: false });
  if (stepError) throw stepError;
  return { student: cleanStudent(student), assignments, results: results || [], step_progress: stepProgress || [] };
}

async function getAllowedAssignment(student: any, assignmentId: string) {
  const { data: assignment, error: assignmentError } = await admin
    .from("assignments")
    .select("*")
    .eq("id", assignmentId)
    .eq("active", true)
    .maybeSingle();
  if (assignmentError || !assignment) throw new Error("ASSIGNMENT_NOT_FOUND");
  const { data: target, error: targetError } = await admin
    .from("assignment_targets")
    .select("id")
    .eq("assignment_id", assignmentId)
    .eq("student_id", student.id)
    .maybeSingle();
  if (targetError || !target) throw new Error("ASSIGNMENT_NOT_ALLOWED");
  return assignment;
}

function clampRatio(value: unknown) {
  const n = Number(value || 0);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

function stepMeta(stepNo: number) {
  if (stepNo === 1) return { step_key: "ko_listening" };
  if (stepNo === 2) return { step_key: "en_listening" };
  if (stepNo === 3) return { step_key: "word_game" };
  return { step_key: "reading_array" };
}

async function upsertStepProgress(student: any, assignment: any, body: any) {
  const stepNo = Math.max(1, Math.min(4, Math.round(Number(body.step_no || 0))));
  const totalItems = Math.max(0, Math.round(Number(body.total_items || 0)));
  const correctItems = Math.max(0, Math.round(Number(body.correct_items || 0)));
  const score = body.score === undefined || body.score === null
    ? null
    : Math.max(0, Math.min(100, Math.round(Number(body.score || 0))));
  const completedAt = body.completed_at || new Date().toISOString();
  const ratio = body.progress_ratio === undefined
    ? (body.is_completed === false ? 0 : 1)
    : clampRatio(body.progress_ratio);
  const { error } = await admin.from("assignment_step_progress").upsert({
    assignment_id: assignment.id,
    student_id: student.id,
    classroom_id: student.classroom_id,
    unit_id: assignment.unit_id,
    step_no: stepNo,
    step_key: stepMeta(stepNo).step_key,
    started_at: body.started_at || null,
    completed_at: body.is_completed === false ? null : completedAt,
    is_completed: body.is_completed !== false,
    progress_ratio: ratio,
    score,
    total_items: totalItems,
    correct_items: correctItems,
    raw: body.raw || {},
    updated_at: new Date().toISOString(),
  }, { onConflict: "assignment_id,student_id,step_no" });
  if (error) throw error;
}

async function refreshDailyStats(student: any, completedAtIso: string) {
  const day = completedAtIso.slice(0, 10);
  const start = `${day}T00:00:00.000Z`;
  const endDate = new Date(start);
  endDate.setUTCDate(endDate.getUTCDate() + 1);
  const end = endDate.toISOString();
  const { data, error } = await admin
    .from("assignment_results")
    .select("score,duration_seconds")
    .eq("student_id", student.id)
    .gte("last_completed_at", start)
    .lt("last_completed_at", end);
  if (error) throw error;
  const rows = data || [];
  const completed = rows.length;
  const totalDuration = rows.reduce((sum, r) => sum + Number(r.duration_seconds || 0), 0);
  const avg = completed ? rows.reduce((sum, r) => sum + Number(r.score || 0), 0) / completed : 0;
  await admin.from("daily_student_stats").upsert({
    student_id: student.id,
    classroom_id: student.classroom_id,
    stat_date: day,
    completed_count: completed,
    total_duration_seconds: totalDuration,
    avg_score: Number(avg.toFixed(2)),
    updated_at: new Date().toISOString(),
  }, { onConflict: "student_id,stat_date" });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    const body = await req.json().catch(() => ({}));
    const action = body.action || "dashboard";

    if (action === "login") {
      const classroomId = String(body.classroom_id || "default").trim() || "default";
      const code = String(body.student_code || "").trim().toLowerCase();
      const pin = String(body.pin || "").trim();
      if (!/^s\d{3,}$/i.test(code) || !/^\d{4}$/.test(pin)) throw new Error("INVALID_LOGIN");
      const { data: student, error } = await admin
        .from("students")
        .select("*")
        .eq("classroom_id", classroomId)
        .eq("student_code", code)
        .eq("active", true)
        .maybeSingle();
      if (error || !student) throw new Error("INVALID_LOGIN");
      if (student.pin_hash !== await pinHash(classroomId, code, pin)) throw new Error("INVALID_LOGIN");
      const token = crypto.randomUUID() + "." + crypto.randomUUID();
      const expires = new Date();
      expires.setDate(expires.getDate() + 30);
      const { error: sessionError } = await admin.from("student_sessions").insert({
        student_id: student.id,
        classroom_id: classroomId,
        token_hash: await tokenHash(token),
        expires_at: expires.toISOString(),
      });
      if (sessionError) throw sessionError;
      return json({ session_token: token, expires_at: expires.toISOString(), student: cleanStudent(student) });
    }

    const { student } = await requireStudent(req, body);
    if (action === "dashboard") return json(await studentDashboard(student));

    if (action === "getRelationGame") {
      const { data: set, error: setError } = await admin
        .from("vocab_relation_sets")
        .select("*")
        .eq("classroom_id", student.classroom_id)
        .eq("status", "published")
        .order("version", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (setError) throw setError;
      if (!set) return json({ set: null, attempt: null });
      const { data: attempt, error: attemptError } = await admin
        .from("vocab_relation_attempts")
        .select("*")
        .eq("student_id", student.id)
        .eq("set_id", set.id)
        .eq("set_version", set.version)
        .maybeSingle();
      if (attemptError) throw attemptError;
      return json({ set, attempt: attempt || null });
    }

    if (action === "saveRelationProgress") {
      const setId = String(body.set_id || "");
      const { data: set, error: setError } = await admin
        .from("vocab_relation_sets")
        .select("id,version")
        .eq("id", setId)
        .eq("classroom_id", student.classroom_id)
        .eq("status", "published")
        .maybeSingle();
      if (setError || !set) throw new Error("RELATION_SET_NOT_AVAILABLE");
      const synonymScore = body.synonym_score == null ? null : Math.max(0, Math.min(100, Math.round(Number(body.synonym_score))));
      const antonymScore = body.antonym_score == null ? null : Math.max(0, Math.min(100, Math.round(Number(body.antonym_score))));
      const status = ["learning","synonym_quiz","antonym_quiz","completed"].includes(body.status) ? body.status : "learning";
      const totalScore = synonymScore == null || antonymScore == null ? null : Math.round((synonymScore + antonymScore) / 2);
      const { data, error } = await admin.from("vocab_relation_attempts").upsert({
        classroom_id: student.classroom_id,
        student_id: student.id,
        set_id: set.id,
        set_version: set.version,
        status,
        last_exam_no: Math.max(18, Math.min(42, Math.round(Number(body.last_exam_no || 18)))),
        learned_entry_ids: Array.isArray(body.learned_entry_ids) ? body.learned_entry_ids.slice(0, 500) : [],
        synonym_questions: Array.isArray(body.synonym_questions) ? body.synonym_questions.slice(0, 50) : [],
        antonym_questions: Array.isArray(body.antonym_questions) ? body.antonym_questions.slice(0, 50) : [],
        answers: body.answers && typeof body.answers === "object" ? body.answers : { synonym:[], antonym:[] },
        synonym_score: synonymScore,
        antonym_score: antonymScore,
        total_score: totalScore,
        completed_at: status === "completed" ? new Date().toISOString() : null,
        updated_at: new Date().toISOString(),
      }, { onConflict: "student_id,set_id,set_version" }).select("*").single();
      if (error) throw error;
      return json({ attempt: data });
    }

    if (action === "saveGameActivity") {
      const gameType = String(body.game_type || "").trim();
      const gameKey = String(body.game_key || "").trim().slice(0, 200);
      if (!["mock","relations","syntax"].includes(gameType) || !gameKey) throw new Error("INVALID_GAME_ACTIVITY");
      const status = ["started","learning","completed"].includes(body.status) ? body.status : "learning";
      const score = body.score == null ? null : Math.max(0, Math.min(100, Math.round(Number(body.score))));
      const { data, error } = await admin.from("student_game_activity").upsert({
        classroom_id: student.classroom_id,
        student_id: student.id,
        game_type: gameType,
        game_key: gameKey,
        game_title: String(body.game_title || gameKey).slice(0, 200),
        status,
        score,
        last_exam_no: body.last_exam_no == null ? null : Math.max(1, Math.min(100, Math.round(Number(body.last_exam_no)))),
        details: body.details && typeof body.details === "object" ? body.details : {},
        completed_at: status === "completed" ? new Date().toISOString() : null,
        updated_at: new Date().toISOString(),
      }, { onConflict: "student_id,game_type,game_key" }).select("*").single();
      if (error) throw error;
      return json({ activity: data });
    }

    if (action === "savePushSubscription") {
      const sub = body.subscription || {};
      const endpoint = String(sub.endpoint || "");
      const p256dh = String(sub.keys?.p256dh || "");
      const auth = String(sub.keys?.auth || "");
      if (!endpoint || !p256dh || !auth) throw new Error("INVALID_PUSH_SUBSCRIPTION");
      const { error } = await admin.from("push_subscriptions").upsert({
        student_id: student.id,
        classroom_id: student.classroom_id,
        endpoint,
        p256dh,
        auth,
        user_agent: String(body.user_agent || ""),
        active: true,
        updated_at: new Date().toISOString(),
      }, { onConflict: "endpoint" });
      if (error) throw error;
      return json({ ok: true });
    }

    if (action === "recordStepProgress") {
      const assignmentId = String(body.assignment_id || "");
      const assignment = await getAllowedAssignment(student, assignmentId);
      await upsertStepProgress(student, assignment, body);
      return json({ ok: true });
    }

    if (action === "recordWordGame") {
      const assignmentId = String(body.assignment_id || "");
      const assignment = await getAllowedAssignment(student, assignmentId);
      const attempts = Array.isArray(body.attempts) ? body.attempts.slice(0, 200) : [];
      if (attempts.length) {
        const rows = attempts.map((a: any, idx: number) => ({
          assignment_id: assignment.id,
          student_id: student.id,
          classroom_id: student.classroom_id,
          unit_id: assignment.unit_id,
          sentence_index: Math.max(0, Math.round(Number(a.sentence_index || 0))),
          card_index: Math.max(0, Math.round(Number(a.card_index ?? idx))),
          word: String(a.word || "").slice(0, 120),
          selected_meaning: a.selected_meaning ? String(a.selected_meaning).slice(0, 300) : null,
          correct_meaning: String(a.correct_meaning || "").slice(0, 300),
          is_correct: !!a.is_correct,
          tapped_words: Array.isArray(a.tapped_words) ? a.tapped_words.map((w: unknown) => String(w).slice(0, 120)).slice(0, 40) : [],
          choices: Array.isArray(a.choices) ? a.choices.slice(0, 8) : [],
        })).filter((r: any) => r.word && r.correct_meaning);
        if (rows.length) {
          const { error } = await admin.from("word_game_attempts").insert(rows);
          if (error) throw error;
          const wordLogs = rows.map((r: any) => ({
            assignment_id: assignment.id,
            student_id: student.id,
            classroom_id: student.classroom_id,
            unit_id: assignment.unit_id,
            sentence_index: r.sentence_index,
            word: r.word,
            action_type: r.is_correct ? "card_correct" : "card_wrong",
          }));
          const { error: logError } = await admin.from("student_word_logs").insert(wordLogs);
          if (logError) throw logError;
        }
      }
      const tapped = Array.isArray(body.tapped_words) ? body.tapped_words.slice(0, 200) : [];
      if (tapped.length) {
        const tapRows = tapped.map((t: any) => ({
          assignment_id: assignment.id,
          student_id: student.id,
          classroom_id: student.classroom_id,
          unit_id: assignment.unit_id,
          sentence_index: Math.max(0, Math.round(Number(t.sentence_index || 0))),
          word: String(t.word || "").slice(0, 120),
          action_type: "tap",
        })).filter((r: any) => r.word);
        if (tapRows.length) {
          const { error } = await admin.from("student_word_logs").insert(tapRows);
          if (error) throw error;
        }
      }
      await upsertStepProgress(student, assignment, {
        step_no: 3,
        is_completed: true,
        progress_ratio: 1,
        score: body.score,
        total_items: body.total_items,
        correct_items: body.correct_items,
        raw: body.raw || { attempts_count: attempts.length },
      });
      return json({ ok: true });
    }

    if (action === "recordResult") {
      const assignmentId = String(body.assignment_id || "");
      const assignment = await getAllowedAssignment(student, assignmentId);

      const completedAt = new Date();
      const dueAt = assignment.due_at ? new Date(assignment.due_at) : null;
      const isLate = !!(dueAt && completedAt.getTime() > dueAt.getTime());
      const score = Math.max(0, Math.min(100, Math.round(Number(body.score || 0))));
      const totalItems = Math.max(0, Number(body.total_items || 0));
      const correctFirstTry = Math.max(0, Number(body.correct_first_try || 0));
      const durationSeconds = Math.max(0, Math.round(Number(body.duration_seconds || 0)));
      const status = isLate ? "late_completed" : "completed";

      const attemptRow = {
        assignment_id: assignment.id,
        student_id: student.id,
        classroom_id: student.classroom_id,
        unit_id: assignment.unit_id,
        title: assignment.title,
        started_at: body.started_at || null,
        completed_at: completedAt.toISOString(),
        duration_seconds: durationSeconds,
        score,
        total_items: totalItems,
        correct_first_try: correctFirstTry,
        status,
        raw: body.raw || {},
      };
      const { error: attemptError } = await admin.from("game_attempts").insert(attemptRow);
      if (attemptError) throw attemptError;

      const { data: prev } = await admin
        .from("assignment_results")
        .select("attempts_count")
        .eq("assignment_id", assignment.id)
        .eq("student_id", student.id)
        .maybeSingle();

      const resultRow = {
        assignment_id: assignment.id,
        student_id: student.id,
        classroom_id: student.classroom_id,
        unit_id: assignment.unit_id,
        title: assignment.title,
        last_completed_at: completedAt.toISOString(),
        duration_seconds: durationSeconds,
        score,
        total_items: totalItems,
        correct_first_try: correctFirstTry,
        status,
        is_late: isLate,
        attempts_count: Number(prev?.attempts_count || 0) + 1,
        updated_at: completedAt.toISOString(),
      };
      const { data: result, error: resultError } = await admin
        .from("assignment_results")
        .upsert(resultRow, { onConflict: "assignment_id,student_id" })
        .select("*")
        .single();
      if (resultError) throw resultError;
      await upsertStepProgress(student, assignment, {
        step_no: 4,
        started_at: body.started_at || null,
        is_completed: true,
        progress_ratio: 1,
        score,
        total_items: totalItems,
        correct_items: correctFirstTry,
        raw: body.raw || {},
      });
      await refreshDailyStats(student, completedAt.toISOString());
      return json({ result });
    }

    return json({ error: "UNKNOWN_ACTION" }, 400);
  } catch (e) {
    return json({ error: e.message || "SERVER_ERROR" }, 400);
  }
});
