import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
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

function makePin() {
  return String(Math.floor(Math.random() * 10000)).padStart(4, "0");
}

async function requireTeacher(req: Request) {
  const auth = req.headers.get("Authorization") || "";
  const jwt = auth.replace(/^Bearer\s+/i, "");
  if (!jwt) throw new Error("TEACHER_LOGIN_REQUIRED");
  const { data, error } = await admin.auth.getUser(jwt);
  if (error || !data.user) throw new Error("TEACHER_LOGIN_REQUIRED");
  return data.user;
}

async function ensureClass(classroomId: string, teacherId: string) {
  const id = String(classroomId || "default").trim() || "default";
  const { data } = await admin.from("classes").select("*").eq("classroom_id", id).maybeSingle();
  if (!data) {
    const { error } = await admin.from("classes").insert({ classroom_id: id, teacher_id: teacherId, name: id });
    if (error) throw error;
    return { classroom_id: id, teacher_id: teacherId, name: id };
  }
  if (data.teacher_id !== teacherId) throw new Error("CLASSROOM_OWNED_BY_ANOTHER_TEACHER");
  return data;
}

async function nextStudentCode(classroomId: string) {
  const { data, error } = await admin
    .from("students")
    .select("student_code")
    .eq("classroom_id", classroomId);
  if (error) throw error;
  const max = (data || []).reduce((acc, row) => {
    const m = /^s(\d{3,})$/i.exec(row.student_code || "");
    return m ? Math.max(acc, Number(m[1])) : acc;
  }, 0);
  return `s${String(max + 1).padStart(3, "0")}`;
}

async function overview(classroomId: string) {
  const [students, assignments, targets, results, stepProgress, wordGameAttempts, wordLogs, reminderLogs, pushSubscriptions] = await Promise.all([
    admin.from("students").select("id,classroom_id,student_code,display_name,active,created_at,updated_at").eq("classroom_id", classroomId).order("student_code"),
    admin.from("assignments").select("*").eq("classroom_id", classroomId).order("due_at", { ascending: true }),
    admin.from("assignment_targets").select("*").eq("classroom_id", classroomId),
    admin.from("assignment_results").select("*").eq("classroom_id", classroomId).order("last_completed_at", { ascending: false }),
    admin.from("assignment_step_progress").select("*").eq("classroom_id", classroomId).order("updated_at", { ascending: false }),
    admin.from("word_game_attempts").select("*").eq("classroom_id", classroomId).order("created_at", { ascending: false }).limit(500),
    admin.from("student_word_logs").select("*").eq("classroom_id", classroomId).order("created_at", { ascending: false }).limit(500),
    admin.from("reminder_logs").select("*").eq("classroom_id", classroomId).order("created_at", { ascending: false }).limit(100),
    admin.from("push_subscriptions").select("id,classroom_id,student_id,active,created_at,updated_at").eq("classroom_id", classroomId).eq("active", true),
  ]);
  for (const res of [students, assignments, targets, results, stepProgress, wordGameAttempts, wordLogs, reminderLogs, pushSubscriptions]) if (res.error) throw res.error;
  return {
    students: students.data || [],
    assignments: assignments.data || [],
    targets: targets.data || [],
    results: results.data || [],
    step_progress: stepProgress.data || [],
    word_game_attempts: wordGameAttempts.data || [],
    student_word_logs: wordLogs.data || [],
    reminder_logs: reminderLogs.data || [],
    push_subscriptions: pushSubscriptions.data || [],
  };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    const teacher = await requireTeacher(req);
    const body = await req.json().catch(() => ({}));
    const action = body.action || "overview";
    const classroomId = String(body.classroom_id || "default").trim() || "default";
    await ensureClass(classroomId, teacher.id);

    if (action === "overview") return json(await overview(classroomId));

    if (action === "createStudent") {
      const code = await nextStudentCode(classroomId);
      const pin = makePin();
      const displayName = String(body.display_name || code).trim() || code;
      const { data, error } = await admin.from("students").insert({
        classroom_id: classroomId,
        student_code: code,
        display_name: displayName,
        pin_hash: await pinHash(classroomId, code, pin),
      }).select("*").single();
      if (error) throw error;
      return json({ student: data, pin });
    }

    if (action === "resetPin") {
      const studentId = String(body.student_id || "");
      const { data: student, error: findError } = await admin
        .from("students")
        .select("*")
        .eq("classroom_id", classroomId)
        .eq("id", studentId)
        .single();
      if (findError) throw findError;
      const pin = makePin();
      const { error } = await admin
        .from("students")
        .update({ pin_hash: await pinHash(classroomId, student.student_code, pin), updated_at: new Date().toISOString() })
        .eq("id", student.id);
      if (error) throw error;
      return json({ pin });
    }

    if (action === "setStudentActive") {
      const { error } = await admin
        .from("students")
        .update({ active: !!body.active, updated_at: new Date().toISOString() })
        .eq("classroom_id", classroomId)
        .eq("id", String(body.student_id || ""));
      if (error) throw error;
      return json({ ok: true });
    }

    if (action === "deleteStudent") {
      const studentId = String(body.student_id || "");
      if (!studentId) throw new Error("STUDENT_ID_REQUIRED");
      const { error } = await admin
        .from("students")
        .delete()
        .eq("classroom_id", classroomId)
        .eq("id", studentId);
      if (error) throw error;
      return json({ ok: true });
    }

    if (action === "createAssignment") {
      const title = String(body.title || "").trim();
      const unitId = String(body.unit_id || "").trim();
      if (!title || !unitId) throw new Error("ASSIGNMENT_TITLE_AND_UNIT_REQUIRED");
      const { data: assignment, error } = await admin.from("assignments").insert({
        classroom_id: classroomId,
        unit_id: unitId,
        title,
        start_at: body.start_at || null,
        due_at: body.due_at || null,
        created_by: teacher.id,
        active: true,
      }).select("*").single();
      if (error) throw error;

      let studentIds = Array.isArray(body.student_ids) ? body.student_ids.map(String).filter(Boolean) : [];
      if (!studentIds.length) {
        const { data, error: studentError } = await admin
          .from("students")
          .select("id")
          .eq("classroom_id", classroomId)
          .eq("active", true);
        if (studentError) throw studentError;
        studentIds = (data || []).map(s => s.id);
      } else {
        const { data, error: studentError } = await admin
          .from("students")
          .select("id")
          .eq("classroom_id", classroomId)
          .eq("active", true)
          .in("id", studentIds);
        if (studentError) throw studentError;
        const validIds = (data || []).map(s => s.id);
        if (!validIds.length) throw new Error("NO_VALID_STUDENTS_SELECTED");
        studentIds = validIds;
      }
      if (studentIds.length) {
        const rows = studentIds.map(student_id => ({ assignment_id: assignment.id, classroom_id: classroomId, student_id }));
        const { error: targetError } = await admin.from("assignment_targets").insert(rows);
        if (targetError) throw targetError;
      }
      return json({ assignment, targets: studentIds.length });
    }

    if (action === "setAssignmentActive") {
      const { error } = await admin
        .from("assignments")
        .update({ active: !!body.active, updated_at: new Date().toISOString() })
        .eq("classroom_id", classroomId)
        .eq("id", String(body.assignment_id || ""));
      if (error) throw error;
      return json({ ok: true });
    }

    if (action === "saveRelationSet") {
      const content = body.content && typeof body.content === "object" ? body.content : {};
      const entries = Array.isArray(content.entries) ? content.entries : [];
      const present = new Set(entries.map((entry: any) => Number(entry.examNo)).filter((n: number) => n >= 18 && n <= 42));
      if (entries.length === 0 || present.size !== 25) throw new Error("RELATION_SET_18_42_REQUIRED");
      const requestedStatus = body.status === "published" ? "published" : "draft";
      const { data: latest, error: latestError } = await admin
        .from("vocab_relation_sets")
        .select("version")
        .eq("classroom_id", classroomId)
        .order("version", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (latestError) throw latestError;
      const version = Math.max(1, Number(body.version || latest?.version || 1));
      const row = {
        classroom_id: classroomId,
        title: String(body.title || "2026학년도 수능영어 동의어·반의어 18~42번").slice(0, 200),
        source_file_name: String(body.source_file_name || "").slice(0, 300) || null,
        range_start: 18,
        range_end: 42,
        status: requestedStatus,
        version,
        content,
        owner_id: teacher.id,
        updated_at: new Date().toISOString(),
        published_at: requestedStatus === "published" ? new Date().toISOString() : null,
      };
      const { data, error } = await admin.from("vocab_relation_sets")
        .upsert(row, { onConflict: "classroom_id,version" }).select("*").single();
      if (error) throw error;
      return json({ set: data });
    }

    if (action === "relationOverview") {
      const [sets, attempts] = await Promise.all([
        admin.from("vocab_relation_sets").select("*").eq("classroom_id", classroomId).order("version", { ascending: false }),
        admin.from("vocab_relation_attempts").select("*").eq("classroom_id", classroomId).order("updated_at", { ascending: false }).limit(500),
      ]);
      if (sets.error) throw sets.error;
      if (attempts.error) throw attempts.error;
      return json({ sets: sets.data || [], attempts: attempts.data || [] });
    }

    if (action === "gameActivityOverview") {
      const [students, results, activities] = await Promise.all([
        admin.from("students").select("id,student_code,display_name,active").eq("classroom_id", classroomId).order("student_code"),
        admin.from("assignment_results").select("student_id,assignment_id,total_score,last_completed_at").eq("classroom_id", classroomId).order("last_completed_at", { ascending: false }),
        admin.from("student_game_activity").select("*").eq("classroom_id", classroomId).order("updated_at", { ascending: false }).limit(1000),
      ]);
      if (students.error) throw students.error;
      if (results.error) throw results.error;
      if (activities.error) throw activities.error;
      return json({ students: students.data || [], results: results.data || [], activities: activities.data || [] });
    }

    if (action === "logReminder") {
      const rows = Array.isArray(body.rows) ? body.rows : [];
      if (!rows.length) return json({ inserted: 0 });
      const cleanRows = rows.slice(0, 200).map((row: any) => ({
        classroom_id: classroomId,
        student_id: row.student_id || null,
        assignment_id: row.assignment_id || null,
        reminder_type: String(row.reminder_type || "manual"),
        channel: String(row.channel || "copy"),
        status: String(row.status || "created"),
        message: String(row.message || ""),
        created_by: teacher.id,
      }));
      const { error } = await admin.from("reminder_logs").insert(cleanRows);
      if (error) throw error;
      return json({ inserted: cleanRows.length });
    }

    return json({ error: "UNKNOWN_ACTION" }, 400);
  } catch (e) {
    return json({ error: e.message || "SERVER_ERROR" }, 400);
  }
});
