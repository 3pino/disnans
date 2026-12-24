//! 設定項目の定義（ステップ8・V5）。キー・保存先（scope）・型・既定値を、ここの一か所に置く。
//!
//! 保存先の分類（development/design/settings-storage.md）:
//! - `User`: ユーザー共通。サーバーの `/api/me/prefs` に置く（この表は値の形と既定を決めるだけ）。
//! - `Device`: デバイスごと。サーバーの `/api/me/devices/{id}/prefs` に置く（`normalize_device_prefs` で正規化する）。
//! - `Local`: このデバイスだけ。サーバーには送らない（接続先・開発用の値・更新の確認など）。
//!
//! GUI の既存の保存先（localStorage のキー）の移行は GUI 側の作業。ここのキーは、サーバーに置く JSON の項目名。
//! 既定値は、GUI が今使っている値と同じにする（`DEFAULT_CALL_SETTINGS` など。変えるときは理由を残す）。

use serde::Serialize;
use serde_json::{Map, Value};

/// 保存先
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Scope {
    User,
    Device,
    Local,
}

/// 値の型
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Kind {
    Bool,
    /// 数。有限な数だけ受け、範囲の外は範囲内に収める
    Number {
        min: f64,
        max: f64,
    },
    /// 文字列の選択肢。`nullable` なら null も受ける
    Choice {
        options: &'static [&'static str],
        nullable: bool,
    },
    /// 文字列（空を含む）
    Text,
    /// 文字列、または null（`null` は「未設定」）
    NullableText,
    /// 文字列の配列
    TextList,
    /// ホットキー（コマンド ID → キーの一覧）。`prefs.svelte`・`commands.svelte.ts` の `normalizeHotkeys` と同じ
    HotkeyMap,
    /// スラッシュコマンドの別名（コマンド ID → 名前）。`slashAlias.ts` の `normalizeSlashAliases` と同じ
    SlashAliases,
    /// Enter の動作（enter・shift・ctrl・alt）。`enterKeys.ts` の `normalizeEnterKeys` と同じ
    EnterKeys,
    /// 「＋」メニューの並び・隠す項目。`composerMenu.ts` の `normalizeComposerMenu` と同じ
    ComposerMenu,
    /// ナビの項目の並び（`navBar.ts` の `normalizeNavItems`）。削除した項目は捨て、本体の 2 つは必ず入れる
    NavItems,
    /// ナビの表示名（`navBar.ts` の `normalizeNavLabels`）。文字列の値だけ、前後の空白を除く（空欄は残す）
    NavLabels,
    /// 通話の出力先（`{id, kind, label}` の文字列の 3 つがそろったものだけ。それ以外は null）
    AudioOutput,
    /// 画面共有の設定（`{fps, quality, color}`）。null は「未設定」。オブジェクトなら、外れた項目だけ既定に直す
    ScreenShare,
    /// フォルダごとの表示（`{ パス: {view, sortKey, sortOrder} }`）。件数と大きさに上限がある（`explorer_dirs`）
    ExplorerDirs,
}

/// 既定値
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum DefaultValue {
    Null,
    Bool(bool),
    Number(f64),
    Text(&'static str),
    EmptyList,
    EmptyObject,
    /// JSON の値（テキスト）。定義の中で書く。正しい JSON であること（テストで確認する）
    Json(&'static str),
}

impl DefaultValue {
    fn to_value(self) -> Value {
        match self {
            Self::Null => Value::Null,
            Self::Bool(b) => Value::Bool(b),
            Self::Number(n) => serde_json::Number::from_f64(n).map_or(Value::Null, Value::Number),
            Self::Text(s) => Value::String(s.to_owned()),
            Self::EmptyList => Value::Array(Vec::new()),
            Self::EmptyObject => Value::Object(Map::new()),
            Self::Json(text) => serde_json::from_str(text).unwrap_or(Value::Null),
        }
    }
}

/// 設定項目 1 つ
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Def {
    pub key: &'static str,
    pub scope: Scope,
    pub kind: Kind,
    pub default: DefaultValue,
}

/// 文字列の選択肢の候補（`Kind::Choice`）
///
/// 画面の向きの `auto` は、画面の「自動回転」ではなく「デバイスの設定に従う」。以前の「自動回転」はデバイスの設定に
/// 従う動作で、選んでいない人にも既定値として `auto` が保存されているため、値の意味（動作）を変えていない。
/// 「自動回転」は `sensor`。`sensor` を知らない版は `auto` に戻す
pub const ORIENTATION_OPTIONS: &[&str] = &["auto", "sensor", "media", "portrait"];
pub const DEVICE_KIND_OPTIONS: &[&str] = &["smartphone", "tablet", "laptop", "monitor"];
pub const THEME_OPTIONS: &[&str] = &["system", "light", "dark"];
/// 通話に参加したときの状態: なし（既定）・ミュート（マイクを止める）・スピーカーミュート（相手の音も止める）。
/// 古い真偽値の `joinMuted` は、`joinMode` が無いときだけ読み替える（`join_mode_from_legacy`）
pub const JOIN_MODE_KEY: &str = "joinMode";
pub const JOIN_MODE_OPTIONS: &[&str] = &["none", "mic", "speaker"];
/// 古い真偽値の参加時のミュート（読み替えの元。残す。消さない）
const JOIN_MUTED_LEGACY_KEY: &str = "joinMuted";
/// Enter キーの動作（`enterKeys.ts` の ACTIONS）と組み合わせ
const ENTER_ACTIONS: &[&str] = &["send", "newline", "none"];
const ENTER_COMBOS: &[&str] = &["enter", "shift", "ctrl", "alt"];
/// ナビの既定の並び（`DEFAULT_NAV_ITEMS`）。本体の 2 つ
const NAV_ITEMS_DEFAULT: &str = r#"["app:open-chat","app:open-settings"]"#;
/// 削除した項目（`NAV_REMOVED_IDS`）。読むときに捨てる
const NAV_REMOVED_IDS: &[&str] = &["app:open-threads"];
/// 必ず出す項目（`NAV_REQUIRED_IDS`）。無ければ末尾に足す
const NAV_REQUIRED_IDS: &[&str] = &["app:open-chat", "app:open-settings"];
/// 既定: Enter・Shift+Enter は改行、Ctrl+Enter・Alt+Enter は送信（`DEFAULT_ENTER_KEYS`）
const ENTER_KEYS_DEFAULT: &str =
    r#"{"enter":"newline","shift":"newline","ctrl":"send","alt":"send"}"#;

/// 通話の上限（dBFS）。`call/pure.ts` の `LIMIT_DB_MIN` / `LIMIT_DB_MAX` / `LIMIT_DB_DEFAULT` と同じ
pub const LIMIT_DB_MIN: f64 = -18.0;
pub const LIMIT_DB_MAX: f64 = -3.0;
pub const LIMIT_DB_DEFAULT: f64 = -6.0;
/// マイクの音量の上限（等倍が 1）。`call/pure.ts` の `MIC_VOLUME_MAX`
pub const MIC_VOLUME_MAX: f64 = 2.0;
/// 相手の音量の上限。`call/pure.ts` の `OUT_VOLUME_MAX`
pub const OUT_VOLUME_MAX: f64 = 1.0;

/// 設定項目の一覧。順序は表示や一覧の都合で変えてよいが、キーは変えない（サーバーに保存済みの値の名前）
pub const DEFINITIONS: &[Def] = &[
    // ---- ユーザー共通（サーバーの prefs）----
    Def {
        key: "theme",
        scope: Scope::User,
        kind: Kind::Choice {
            options: THEME_OPTIONS,
            nullable: false,
        },
        default: DefaultValue::Text("system"),
    },
    Def {
        key: "customTheme",
        scope: Scope::User,
        kind: Kind::NullableText,
        default: DefaultValue::Null,
    },
    Def {
        key: "navBarItems",
        scope: Scope::User,
        kind: Kind::NavItems,
        default: DefaultValue::Json(NAV_ITEMS_DEFAULT),
    },
    Def {
        key: "navBarLabels",
        scope: Scope::User,
        kind: Kind::NavLabels,
        default: DefaultValue::EmptyObject,
    },
    Def {
        key: JOIN_MODE_KEY,
        scope: Scope::User,
        kind: Kind::Choice {
            options: JOIN_MODE_OPTIONS,
            nullable: false,
        },
        default: DefaultValue::Text("none"),
    },
    Def {
        key: "micVolume",
        scope: Scope::User,
        kind: Kind::Number {
            min: 0.0,
            max: MIC_VOLUME_MAX,
        },
        default: DefaultValue::Number(1.0),
    },
    Def {
        key: "outVolume",
        scope: Scope::User,
        kind: Kind::Number {
            min: 0.0,
            max: OUT_VOLUME_MAX,
        },
        default: DefaultValue::Number(1.0),
    },
    Def {
        key: "limiter",
        scope: Scope::User,
        kind: Kind::Bool,
        default: DefaultValue::Bool(true),
    },
    Def {
        key: "limitDb",
        scope: Scope::User,
        kind: Kind::Number {
            min: LIMIT_DB_MIN,
            max: LIMIT_DB_MAX,
        },
        default: DefaultValue::Number(LIMIT_DB_DEFAULT),
    },
    Def {
        key: "hotkeys",
        scope: Scope::User,
        kind: Kind::HotkeyMap,
        default: DefaultValue::EmptyObject,
    },
    Def {
        key: "slashNames",
        scope: Scope::User,
        kind: Kind::SlashAliases,
        default: DefaultValue::EmptyObject,
    },
    Def {
        key: "enterKeys",
        scope: Scope::User,
        kind: Kind::EnterKeys,
        default: DefaultValue::Json(ENTER_KEYS_DEFAULT),
    },
    Def {
        key: "richComposer",
        scope: Scope::User,
        kind: Kind::Bool,
        default: DefaultValue::Bool(true),
    },
    Def {
        key: "composerMenu",
        scope: Scope::User,
        kind: Kind::ComposerMenu,
        default: DefaultValue::Json(r#"{"order":[],"hidden":[]}"#),
    },
    // ---- デバイスごと（サーバーのデバイスの prefs）----
    Def {
        key: "inputId",
        scope: Scope::Device,
        kind: Kind::Text,
        default: DefaultValue::Text(""),
    },
    Def {
        key: "output",
        scope: Scope::Device,
        kind: Kind::AudioOutput,
        default: DefaultValue::Null,
    },
    Def {
        key: "deviceKind",
        scope: Scope::Device,
        kind: Kind::Choice {
            options: DEVICE_KIND_OPTIONS,
            nullable: true,
        },
        default: DefaultValue::Null,
    },
    Def {
        key: "hideNavigationBar",
        scope: Scope::Device,
        kind: Kind::Bool,
        default: DefaultValue::Bool(false),
    },
    Def {
        key: "hapticsEnabled",
        scope: Scope::Device,
        kind: Kind::Bool,
        default: DefaultValue::Bool(true),
    },
    Def {
        key: "orientation",
        scope: Scope::Device,
        kind: Kind::Choice {
            options: ORIENTATION_OPTIONS,
            nullable: false,
        },
        default: DefaultValue::Text("auto"),
    },
    Def {
        key: "pluginsDisabled",
        scope: Scope::Device,
        kind: Kind::TextList,
        default: DefaultValue::EmptyList,
    },
    Def {
        key: "pluginsDevDir",
        scope: Scope::Device,
        kind: Kind::NullableText,
        default: DefaultValue::Null,
    },
    Def {
        key: "screenShare",
        scope: Scope::Device,
        kind: Kind::ScreenShare,
        default: DefaultValue::Null,
    },
    Def {
        key: "explorerDirs",
        scope: Scope::Device,
        kind: Kind::ExplorerDirs,
        default: DefaultValue::EmptyObject,
    },
    // ---- このデバイスだけ（サーバーに送らない。キーは移行の目印として一覧に置く）----
    Def {
        key: "server",
        scope: Scope::Local,
        kind: Kind::NullableText,
        default: DefaultValue::Null,
    },
    Def {
        key: "devUser",
        scope: Scope::Local,
        kind: Kind::NullableText,
        default: DefaultValue::Null,
    },
    Def {
        key: "updateCheckedAt",
        scope: Scope::Local,
        kind: Kind::Number {
            min: 0.0,
            max: f64::MAX,
        },
        default: DefaultValue::Null,
    },
    Def {
        key: "updateNotifiedVersion",
        scope: Scope::Local,
        kind: Kind::NullableText,
        default: DefaultValue::Null,
    },
];

/// デバイスごとの項目（`/api/me/devices/{id}/prefs` の中身）
pub fn device_definitions() -> impl Iterator<Item = &'static Def> {
    DEFINITIONS.iter().filter(|d| d.scope == Scope::Device)
}

/// ユーザー共通の項目（`/api/me/prefs` の中身）
pub fn user_definitions() -> impl Iterator<Item = &'static Def> {
    DEFINITIONS.iter().filter(|d| d.scope == Scope::User)
}

/// 既定値のデバイスごとの設定（オブジェクト）
pub fn device_defaults() -> Value {
    Value::Object(
        device_definitions()
            .map(|d| (d.key.to_owned(), d.default.to_value()))
            .collect(),
    )
}

/// 1 つの値を定義に合わせる。合わなければ既定値にする（数だけは範囲に収める）。
pub fn normalize_value(def: &Def, value: Option<&Value>) -> Value {
    let fallback = || def.default.to_value();
    match (def.kind, value) {
        (Kind::Bool, Some(Value::Bool(b))) => Value::Bool(*b),
        (Kind::Number { min, max }, Some(v)) => match v.as_f64() {
            Some(n) if n.is_finite() => {
                let n = n.clamp(min, max);
                serde_json::Number::from_f64(n).map_or_else(fallback, Value::Number)
            }
            _ => fallback(),
        },
        (Kind::Choice { options, nullable }, Some(v)) => match v {
            Value::String(s) if options.contains(&s.as_str()) => v.clone(),
            Value::Null if nullable => Value::Null,
            _ => fallback(),
        },
        (Kind::Text, Some(Value::String(s))) => Value::String(s.clone()),
        (Kind::NullableText, Some(Value::String(s))) => Value::String(s.clone()),
        (Kind::NullableText, Some(Value::Null)) => Value::Null,
        (Kind::TextList, Some(Value::Array(items))) if items.iter().all(Value::is_string) => {
            Value::Array(items.clone())
        }
        (Kind::HotkeyMap, Some(v)) => hotkey_map(v),
        (Kind::SlashAliases, Some(v)) => slash_aliases(v),
        (Kind::EnterKeys, Some(v)) => enter_keys(v),
        (Kind::ComposerMenu, Some(v)) => composer_menu(v),
        (Kind::NavItems, Some(v)) => nav_items(v),
        (Kind::NavLabels, Some(v)) => nav_labels(v),
        (Kind::AudioOutput, Some(v)) => audio_output(v),
        (Kind::ScreenShare, Some(v)) => screen_share(v),
        (Kind::ExplorerDirs, Some(v)) => explorer_dirs(v),
        (_, None) => fallback(),
        _ => fallback(),
    }
}

/// 既定の値（定義の既定を JSON にしたもの）
pub fn default_of(def: &Def) -> Value {
    def.default.to_value()
}

/// `normalizeNavItems`: 配列でなければ既定。空でない文字列の重複なしで、削除した項目を除き、必須の項目を末尾に足す
fn nav_items(raw: &Value) -> Value {
    let Value::Array(items) = raw else {
        return default_of(find_definition("navBarItems").expect("navBarItems is defined"));
    };
    let mut out: Vec<Value> = unique_strings(items)
        .into_iter()
        .filter(|v| !v.as_str().is_some_and(|s| NAV_REMOVED_IDS.contains(&s)))
        .collect();
    for id in NAV_REQUIRED_IDS {
        if !out.iter().any(|v| v.as_str() == Some(*id)) {
            out.push(Value::String((*id).to_owned()));
        }
    }
    Value::Array(out)
}

/// 画面共有の FPS・画質・色数の一覧（`call/screen` の型と同じ）
const SCREEN_FPS: [u64; 2] = [5, 20];
const SCREEN_QUALITY: &[&str] = &["p480", "p720", "p1080"];
const SCREEN_COLOR: &[&str] = &["full", "c256", "gray"];

/// 画面共有の設定。オブジェクトでなければ null（未設定）。オブジェクトなら、外れた項目だけ既定（5・p720・full）に直す
fn screen_share(raw: &Value) -> Value {
    let Value::Object(map) = raw else {
        return Value::Null;
    };
    let fps = match map.get("fps").and_then(Value::as_u64) {
        Some(n) if SCREEN_FPS.contains(&n) => n,
        _ => SCREEN_FPS[0],
    };
    let quality = match map.get("quality").and_then(Value::as_str) {
        Some(q) if SCREEN_QUALITY.contains(&q) => q,
        _ => "p720",
    };
    let color = match map.get("color").and_then(Value::as_str) {
        Some(c) if SCREEN_COLOR.contains(&c) => c,
        _ => "full",
    };
    serde_json::json!({"fps": fps, "quality": quality, "color": color})
}

/// フォルダごとの表示の件数の上限と、JSON（コンパクトな書き方）の大きさの上限
const EXPLORER_DIRS_MAX_ENTRIES: usize = 200;
const EXPLORER_DIRS_MAX_BYTES: usize = 24 * 1024;

/// フォルダごとの表示。オブジェクトでなければ空。各項目は、オブジェクトでなければ捨てる。
/// 中の値は 1 つずつ直す（外れたものは既定: details・name・asc。古い `list` は `details`）。
/// 件数（200）を超えたら、キーの順（JSON オブジェクトの並び。下の注意）で後ろから捨てる。
/// 大きさ（コンパクトな JSON で 24 KiB）を超えたら、同じく後ろから捨てる（先頭の並びをそのまま残す）。
/// 注意: このクレートの serde_json は `preserve_order` を使わないので、オブジェクトの並びは
/// 挿入順ではなくキーの昇順（BTreeMap）。だから「古いものから捨てる」ではなく「キーの昇順で後ろから捨てる」になる。
fn explorer_dirs(raw: &Value) -> Value {
    let Value::Object(map) = raw else {
        return Value::Object(Map::new());
    };
    let mut out = Map::new();
    let mut bytes = 2usize; // "{}"
    for (dir, entry) in map {
        if out.len() >= EXPLORER_DIRS_MAX_ENTRIES {
            break;
        }
        let Some(value) = explorer_entry(entry) else {
            continue;
        };
        let key_len = serde_json::to_string(dir).map_or(0, |s| s.len());
        let value_len = serde_json::to_string(&value).map_or(0, |s| s.len());
        let comma = usize::from(!out.is_empty());
        let added = comma + key_len + 1 + value_len;
        if bytes + added > EXPLORER_DIRS_MAX_BYTES {
            break;
        }
        bytes += added;
        out.insert(dir.clone(), value);
    }
    Value::Object(out)
}

/// フォルダ 1 つ分の表示。オブジェクトでなければ None（捨てる）
fn explorer_entry(raw: &Value) -> Option<Value> {
    let Value::Object(map) = raw else {
        return None;
    };
    let view = match map.get("view").and_then(Value::as_str) {
        Some("grid") => "grid",
        // 古い "list" は details として読む
        _ => "details",
    };
    let sort_key = map
        .get("sortKey")
        .and_then(Value::as_str)
        .filter(|k| matches!(*k, "name" | "modified" | "size"))
        .unwrap_or("name");
    let sort_order = map
        .get("sortOrder")
        .and_then(Value::as_str)
        .filter(|o| matches!(*o, "asc" | "desc"))
        .unwrap_or("asc");
    Some(serde_json::json!({"view": view, "sortKey": sort_key, "sortOrder": sort_order}))
}

/// 出力先: `id`・`kind`・`label` が文字列のとき、その 3 つだけを残す。そろわなければ null（未選択と同じ）
fn audio_output(raw: &Value) -> Value {
    let Value::Object(map) = raw else {
        return Value::Null;
    };
    match (map.get("id"), map.get("kind"), map.get("label")) {
        (Some(Value::String(id)), Some(Value::String(kind)), Some(Value::String(label))) => {
            serde_json::json!({"id": id, "kind": kind, "label": label})
        }
        _ => Value::Null,
    }
}

/// `normalizeNavLabels`: オブジェクトでなければ空。文字列の値だけ残し、前後の空白を除く（空欄は「設定済み」なので残す）
fn nav_labels(raw: &Value) -> Value {
    let Value::Object(map) = raw else {
        return Value::Object(Map::new());
    };
    Value::Object(
        map.iter()
            .filter_map(|(id, v)| {
                v.as_str()
                    .map(|s| (id.clone(), Value::String(s.trim().to_owned())))
            })
            .collect(),
    )
}

/// 定義をキーで探す
pub fn find_definition(key: &str) -> Option<&'static Def> {
    DEFINITIONS.iter().find(|d| d.key == key)
}

/// 文字列の一覧（空でない文字列だけ、重複は最初の 1 つ。順序は保つ）
fn unique_strings(items: &[Value]) -> Vec<Value> {
    let mut out: Vec<Value> = Vec::new();
    for item in items {
        if let Value::String(s) = item
            && !s.is_empty()
            && !out.iter().any(|v| v == item)
        {
            out.push(item.clone());
        }
    }
    out
}

/// `normalizeHotkeys`: 文字列は 1 つの組み合わせ（空は「なし」）、配列は空でない文字列の重複なし一覧。他は捨てる
fn hotkey_map(raw: &Value) -> Value {
    let Value::Object(map) = raw else {
        return Value::Object(Map::new());
    };
    let mut out = Map::new();
    for (id, v) in map {
        match v {
            Value::String(s) if s.is_empty() => {
                out.insert(id.clone(), Value::Array(Vec::new()));
            }
            Value::String(_) => {
                out.insert(id.clone(), Value::Array(vec![v.clone()]));
            }
            Value::Array(items) => {
                out.insert(id.clone(), Value::Array(unique_strings(items)));
            }
            _ => {}
        }
    }
    Value::Object(out)
}

/// `normalizeSlashAliases`: 文字列で、`^[a-z0-9][a-z0-9-]{0,31}$` に合うものだけ
fn slash_aliases(raw: &Value) -> Value {
    let Value::Object(map) = raw else {
        return Value::Object(Map::new());
    };
    let mut out = Map::new();
    for (id, v) in map {
        if let Value::String(s) = v
            && is_slash_name(s)
        {
            out.insert(id.clone(), v.clone());
        }
    }
    Value::Object(out)
}

/// `SLASH_NAME_RE`（`slashCommands.svelte.ts`）と同じ: 先頭は英小文字か数字、以後は英小文字・数字・ハイフン、全体 32 字まで
pub fn is_slash_name(s: &str) -> bool {
    let bytes = s.as_bytes();
    if bytes.is_empty() || bytes.len() > 32 {
        return false;
    }
    let first_ok = bytes[0].is_ascii_lowercase() || bytes[0].is_ascii_digit();
    first_ok
        && bytes
            .iter()
            .enumerate()
            .all(|(i, &b)| b.is_ascii_lowercase() || b.is_ascii_digit() || (i > 0 && b == b'-'))
}

/// `normalizeEnterKeys`: 4 つの組み合わせだけを持つ。読めない項目は既定（`enter`・`shift` は改行、`ctrl`・`alt` は送信）
fn enter_keys(raw: &Value) -> Value {
    let mut out = match DefaultValue::Json(ENTER_KEYS_DEFAULT).to_value() {
        Value::Object(map) => map,
        _ => Map::new(),
    };
    if let Value::Object(map) = raw {
        for combo in ENTER_COMBOS {
            if let Some(Value::String(action)) = map.get(*combo)
                && ENTER_ACTIONS.contains(&action.as_str())
            {
                out.insert((*combo).to_owned(), Value::String(action.clone()));
            }
        }
    }
    Value::Object(out)
}

/// `normalizeComposerMenu`: `order` と `hidden` だけを、空でない文字列の重複なしの一覧で持つ。他の項目（版の印など）は入れない
fn composer_menu(raw: &Value) -> Value {
    let strings = |key: &str| -> Value {
        match raw.get(key) {
            Some(Value::Array(items)) => Value::Array(unique_strings(items)),
            _ => Value::Array(Vec::new()),
        }
    };
    if !raw.is_object() {
        return serde_json::json!({"order": [], "hidden": []});
    }
    serde_json::json!({"order": strings("order"), "hidden": strings("hidden")})
}

/// デバイスごとの設定を正規化する。項目の型が合わないものは既定値に、足りないものは既定値で埋める。
/// 定義に無いキーは、新しい版が書いたものかもしれないので、そのまま残す（消さない）。
/// オブジェクトでない値は、すべて既定値にする。
pub fn normalize_device_prefs(raw: &Value) -> Value {
    let mut out = match raw {
        Value::Object(map) => map.clone(),
        _ => Map::new(),
    };
    for def in device_definitions() {
        let value = normalize_value(def, raw.get(def.key));
        out.insert(def.key.to_owned(), value);
    }
    Value::Object(out)
}

/// ユーザー共通の設定を正規化する（読むときの規則。保存は元のオブジェクトのまま）。
/// 型の合わないものは既定値に、足りないものは既定値で埋める。定義に無いキーは残す。オブジェクトでない値は既定値だけ。
pub fn normalize_user_prefs(raw: &Value) -> Value {
    let mut out = match raw {
        Value::Object(map) => map.clone(),
        _ => Map::new(),
    };
    for def in user_definitions() {
        let value = match (def.key, raw.get(def.key)) {
            // 古い版の保存（joinMuted の真偽値）から読み替える。joinMode が無い・null のときだけ（選び直したあとは、その値を使う）
            (JOIN_MODE_KEY, None | Some(Value::Null)) => join_mode_from_legacy(raw),
            _ => normalize_value(def, raw.get(def.key)),
        };
        out.insert(def.key.to_owned(), value);
    }
    Value::Object(out)
}

/// 古い `joinMuted`（真偽値）からの読み替え: true は「ミュート」、それ以外（false・無い・型が違う）は「なし」。
/// 読むだけで、元の `joinMuted` は消さない（保存のオブジェクトに残す）
pub fn join_mode_from_legacy(raw: &Value) -> Value {
    let muted = raw.get(JOIN_MUTED_LEGACY_KEY) == Some(&Value::Bool(true));
    Value::String(if muted { "mic" } else { "none" }.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn def(key: &str) -> &'static Def {
        DEFINITIONS.iter().find(|d| d.key == key).unwrap()
    }

    #[test]
    fn keys_are_unique() {
        let mut keys: Vec<&str> = DEFINITIONS.iter().map(|d| d.key).collect();
        keys.sort_unstable();
        let before = keys.len();
        keys.dedup();
        assert_eq!(keys.len(), before);
    }

    #[test]
    fn every_default_is_valid_for_its_own_kind() {
        for d in DEFINITIONS {
            assert_eq!(
                normalize_value(d, Some(&d.default.to_value())),
                d.default.to_value(),
                "default of {} must be accepted",
                d.key
            );
        }
    }

    #[test]
    fn device_defaults_match_the_gui_defaults() {
        let defaults = device_defaults();
        assert_eq!(defaults["inputId"], "");
        assert_eq!(defaults["output"], Value::Null);
        assert_eq!(defaults["deviceKind"], Value::Null);
        assert_eq!(defaults["hideNavigationBar"], false);
        assert_eq!(defaults["hapticsEnabled"], true);
        assert_eq!(defaults["orientation"], "auto");
        assert_eq!(defaults["pluginsDisabled"], json!([]));
        assert_eq!(defaults["pluginsDevDir"], Value::Null);
        // 未設定は null（既定の 5・p720・full は表示側の既定。保存の有無を区別するため）
        assert_eq!(defaults["screenShare"], Value::Null);
    }

    #[test]
    fn screen_share_null_means_unconfigured_and_objects_are_fixed_per_field() {
        let def = def("screenShare");
        assert_eq!(normalize_value(def, Some(&Value::Null)), Value::Null);
        assert_eq!(normalize_value(def, Some(&json!("x"))), Value::Null);
        assert_eq!(normalize_value(def, Some(&json!([1]))), Value::Null);
        assert_eq!(
            normalize_value(
                def,
                Some(&json!({"fps": 20, "quality": "p1080", "color": "gray"}))
            ),
            json!({"fps": 20, "quality": "p1080", "color": "gray"})
        );
        // 外れた項目だけ既定に戻る（オブジェクトは「設定済み」のまま）
        assert_eq!(
            normalize_value(
                def,
                Some(&json!({"fps": 7, "quality": "low", "color": "c256"}))
            ),
            json!({"fps": 5, "quality": "p720", "color": "c256"})
        );
        assert_eq!(
            normalize_value(def, Some(&json!({}))),
            json!({"fps": 5, "quality": "p720", "color": "full"})
        );
    }

    #[test]
    fn user_defaults_match_the_call_defaults() {
        // DEFAULT_CALL_SETTINGS（call/pure.ts）と同じ
        assert_eq!(def("joinMode").default.to_value(), json!("none"));
        assert_eq!(def("micVolume").default.to_value(), json!(1.0));
        assert_eq!(def("outVolume").default.to_value(), json!(1.0));
        assert_eq!(def("limiter").default.to_value(), json!(true));
        assert_eq!(def("limitDb").default.to_value(), json!(-6.0));
    }

    #[test]
    fn explorer_dirs_default_is_an_empty_object_and_is_device_scoped() {
        assert_eq!(def("explorerDirs").scope, Scope::Device);
        assert_eq!(defaults_of("explorerDirs"), json!({}));
    }

    fn defaults_of(key: &str) -> Value {
        default_of(def(key))
    }

    #[test]
    fn explorer_dirs_keeps_valid_entries_and_drops_non_objects() {
        let def = def("explorerDirs");
        let raw = json!({
            "": {"view": "grid", "sortKey": "modified", "sortOrder": "desc"},
            "a/b": 5,
            "c": "x",
            "d": {"view": "details", "sortKey": "size", "sortOrder": "asc"}
        });
        let out = normalize_value(def, Some(&raw));
        assert_eq!(
            out,
            json!({
                "": {"view": "grid", "sortKey": "modified", "sortOrder": "desc"},
                "d": {"view": "details", "sortKey": "size", "sortOrder": "asc"}
            })
        );
    }

    #[test]
    fn explorer_dirs_bad_fields_fall_back_per_field_and_old_list_is_details() {
        let def = def("explorerDirs");
        let raw = json!({"x": {"view": "list", "sortKey": "color", "sortOrder": 1}});
        assert_eq!(
            normalize_value(def, Some(&raw)),
            json!({"x": {"view": "details", "sortKey": "name", "sortOrder": "asc"}})
        );
        let bad_view = json!({"x": {"view": "tiles"}});
        assert_eq!(
            normalize_value(def, Some(&bad_view))["x"]["view"],
            "details"
        );
    }

    #[test]
    fn explorer_dirs_non_object_becomes_empty() {
        let def = def("explorerDirs");
        assert_eq!(normalize_value(def, Some(&json!([1, 2]))), json!({}));
        assert_eq!(normalize_value(def, Some(&json!("x"))), json!({}));
        assert_eq!(normalize_value(def, Some(&Value::Null)), json!({}));
    }

    #[test]
    fn explorer_dirs_caps_the_entry_count_at_200() {
        let def = def("explorerDirs");
        let mut map = Map::new();
        for i in 0..250 {
            map.insert(format!("d{i:03}"), json!({"view": "grid"}));
        }
        let out = normalize_value(def, Some(&Value::Object(map)));
        assert_eq!(out.as_object().unwrap().len(), 200);
    }

    #[test]
    fn explorer_dirs_stops_at_the_24_kib_budget_deterministically() {
        let def = def("explorerDirs");
        let long = "p".repeat(300);
        let mut map = Map::new();
        for i in 0..150 {
            map.insert(format!("{long}{i:03}"), json!({"view": "grid"}));
        }
        let raw = Value::Object(map);
        let out = normalize_value(def, Some(&raw));
        let text = serde_json::to_string(&out).unwrap();
        assert!(text.len() <= 24 * 1024, "{}", text.len());
        assert!(out.as_object().unwrap().len() < 150);
        // 同じ入力なら同じ結果（決定的）
        assert_eq!(normalize_value(def, Some(&raw)), out);
    }

    #[test]
    fn scopes_are_as_classified() {
        assert_eq!(def("theme").scope, Scope::User);
        assert_eq!(def("micVolume").scope, Scope::User);
        assert_eq!(def("inputId").scope, Scope::Device);
        assert_eq!(def("orientation").scope, Scope::Device);
        assert_eq!(def("hapticsEnabled").scope, Scope::Device);
        assert_eq!(def("server").scope, Scope::Local);
        // 入力機器・出力先はデバイスごと（ユーザー共通にしてはいけない）
        assert_ne!(def("inputId").scope, Scope::User);
        assert_ne!(def("output").scope, Scope::User);
    }

    #[test]
    fn bad_values_fall_back_to_the_default() {
        let raw = json!({
            "inputId": 3,
            "hideNavigationBar": "yes",
            "hapticsEnabled": "no",
            "orientation": "sideways",
            "deviceKind": "toaster",
            "pluginsDisabled": ["a", 1],
            "pluginsDevDir": 7,
        });
        let out = normalize_device_prefs(&raw);
        assert_eq!(out["inputId"], "");
        assert_eq!(out["hideNavigationBar"], false);
        assert_eq!(out["hapticsEnabled"], true);
        assert_eq!(out["orientation"], "auto");
        assert_eq!(out["deviceKind"], Value::Null);
        assert_eq!(out["pluginsDisabled"], json!([]));
        assert_eq!(out["pluginsDevDir"], Value::Null);
    }

    #[test]
    fn good_values_are_kept_and_unknown_keys_survive() {
        let raw = json!({
            "inputId": "mic-1",
            "output": {"id": "spk", "kind": "speaker", "label": "Speaker"},
            "deviceKind": "tablet",
            "hapticsEnabled": false,
            "orientation": "media",
            "pluginsDisabled": ["dice"],
            "pluginsDevDir": "/home/a/plugins",
            "futureKey": {"keep": true},
        });
        let out = normalize_device_prefs(&raw);
        assert_eq!(out["inputId"], "mic-1");
        assert_eq!(out["output"]["id"], "spk");
        assert_eq!(out["deviceKind"], "tablet");
        assert_eq!(out["hapticsEnabled"], false);
        assert_eq!(out["orientation"], "media");
        assert_eq!(out["pluginsDisabled"], json!(["dice"]));
        assert_eq!(out["pluginsDevDir"], "/home/a/plugins");
        assert_eq!(
            out["futureKey"],
            json!({"keep": true}),
            "unknown keys are kept"
        );
    }

    #[test]
    fn every_orientation_option_is_kept() {
        for value in ORIENTATION_OPTIONS {
            let out = normalize_device_prefs(&json!({ "orientation": value }));
            assert_eq!(out["orientation"], *value);
        }
    }

    #[test]
    fn numbers_are_clamped_and_non_numbers_use_the_default() {
        let user = def("limitDb");
        assert_eq!(normalize_value(user, Some(&json!(-30))), json!(-18.0));
        assert_eq!(normalize_value(user, Some(&json!(0))), json!(-3.0));
        assert_eq!(normalize_value(user, Some(&json!("loud"))), json!(-6.0));
        let mic = def("micVolume");
        assert_eq!(normalize_value(mic, Some(&json!(9))), json!(2.0));
    }

    #[test]
    fn non_object_device_prefs_become_all_defaults() {
        for raw in [json!(null), json!([1]), json!("x"), json!(3)] {
            let out = normalize_device_prefs(&raw);
            assert_eq!(out, device_defaults(), "input {raw}");
        }
    }

    #[test]
    fn user_prefs_fill_defaults_and_keep_unknown_keys() {
        let raw = json!({"theme": "dark", "futureKey": {"x": 1}});
        let out = normalize_user_prefs(&raw);
        assert_eq!(out["theme"], "dark");
        assert_eq!(out["futureKey"], json!({"x": 1}), "unknown keys are kept");
        assert_eq!(
            out["limitDb"],
            json!(-6.0),
            "missing user keys get defaults"
        );
        assert!(
            out.get("inputId").is_none(),
            "device keys are not user prefs"
        );
        for d in user_definitions() {
            assert!(out.get(d.key).is_some(), "{} is filled", d.key);
        }
    }

    #[test]
    fn join_mode_has_three_choices_and_defaults_to_none() {
        let d = def("joinMode");
        assert_eq!(d.scope, Scope::User);
        assert_eq!(
            d.kind,
            Kind::Choice {
                options: &["none", "mic", "speaker"],
                nullable: false,
            }
        );
        assert!(
            DEFINITIONS.iter().all(|x| x.key != "joinMuted"),
            "joinMuted is replaced"
        );
    }

    #[test]
    fn each_join_mode_is_kept_as_chosen() {
        for mode in ["none", "mic", "speaker"] {
            let out = normalize_user_prefs(&json!({"joinMode": mode}));
            assert_eq!(out["joinMode"], mode);
        }
    }

    #[test]
    fn old_join_muted_true_reads_as_mic() {
        let out = normalize_user_prefs(&json!({"joinMuted": true}));
        assert_eq!(out["joinMode"], "mic");
    }

    #[test]
    fn old_join_muted_false_or_absent_reads_as_none() {
        for raw in [
            json!({"joinMuted": false}),
            json!({}),
            json!({"joinMuted": "yes"}),
            json!({"joinMuted": 1}),
            json!({"joinMuted": null}),
        ] {
            let out = normalize_user_prefs(&raw);
            assert_eq!(out["joinMode"], "none", "input {raw}");
        }
    }

    #[test]
    fn a_saved_join_mode_wins_over_the_old_boolean() {
        let out = normalize_user_prefs(&json!({"joinMuted": true, "joinMode": "speaker"}));
        assert_eq!(out["joinMode"], "speaker");
        let out = normalize_user_prefs(&json!({"joinMuted": true, "joinMode": "none"}));
        assert_eq!(
            out["joinMode"], "none",
            "choosing none after an old true stays none"
        );
    }

    #[test]
    fn unknown_join_mode_is_none_not_the_old_boolean() {
        // 知らない値は安全な側（ミュートなし）。古い真偽値があっても、選ばれた値が優先されて既定に戻る
        for raw in [
            json!({"joinMode": "loud"}),
            json!({"joinMode": true, "joinMuted": true}),
            json!({"joinMode": 1, "joinMuted": true}),
        ] {
            let out = normalize_user_prefs(&raw);
            assert_eq!(out["joinMode"], "none", "input {raw}");
        }
    }

    #[test]
    fn migration_keeps_the_old_boolean_in_the_object() {
        // 読み替えても消さない（保存の元のオブジェクトに残る）
        let out = normalize_user_prefs(&json!({"joinMuted": true}));
        assert_eq!(out["joinMuted"], true);
    }

    #[test]
    fn non_object_user_prefs_become_all_defaults() {
        for raw in [json!(null), json!([1]), json!("x")] {
            let out = normalize_user_prefs(&raw);
            for d in user_definitions() {
                assert_eq!(out[d.key], default_of(d), "{} for {raw}", d.key);
            }
        }
    }
}
