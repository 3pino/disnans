/**
 * disnans プラグインの型定義（ホスト API バージョン 16）。
 *
 * プラグインの main.js は ES モジュールで、`Plugin` を継承したクラスを `export default` する。
 * ホスト API はグローバルの `disnans` から取る（`import` は使わない）。
 *
 * ```js
 * // @ts-check
 * /// <reference path="../../packages/plugin-sdk/index.d.ts" />
 * const { Plugin } = disnans;
 * export default class extends Plugin {
 *   onload() { ... }
 * }
 * ```
 *
 * 詳しい作り方は docs/plugins/README.md、UI 部品（disnans.ui）は docs/plugins/ui.md を参照。
 */

export {};

declare global {
  const disnans: Disnans.Host;

  namespace Disnans {
    // ---- 基本の型 ----

    type User = {
      id: string;
      login_name: string;
      display_name: string;
      avatar_url: string | null;
    };

    type Manifest = {
      id: string;
      name: string;
      version: string;
      description: string;
      author: string;
      /** 必要なホスト API の最低の版。本体がこれより古ければ読み込まない */
      minApiVersion: number;
      /**
       * このプラグインを作った（対象の）ホスト API の版。省略すると minApiVersion とみなす。
       * 本体がこれより新しく、その後に削除・意味を変えた API があると、読み込んだうえで設定の一覧に警告が出る（docs/plugins/distribution.md の「互換」）。
       */
      apiVersion?: number;
      /** Lucide のアイコン名（例: `dice-5`。英小文字・数字・ハイフン、64 文字まで）。画像にしたいときは `icon.svg` を同梱する */
      icon?: string;
      /**
       * 使う権限（v15）。`"files"` は共有フォルダ（`this.files`）。入れていないと、その API は `permission_denied` で失敗する。
       * 知らない名前は無視される
       */
      permissions?: string[];
    };

    /** 後始末の関数 */
    type Cleanup = () => void;

    /**
     * アイコンの名前。次の順に探す:
     * 1. 本体の独自のアイコン（`disnans-logo`: アプリのロゴ）
     * 2. addIcon で登録したもの（どのプラグインのものでも）
     * 3. Lucide のアイコン（https://lucide.dev/icons の名前。例: `dice-5`, `message-circle`）
     */
    type IconName = string;

    // ---- グローバルの disnans ----

    interface Host {
      /** ホスト API のバージョン（いまは 19） */
      readonly apiVersion: number;
      /** 継承して使う */
      readonly Plugin: typeof Plugin;
      /** 本体と同じ見た目の部品 */
      readonly ui: Ui;
      /** 本体が投げる例外（code 付き。docs/plugins/views.md の「エラー」）。`instanceof` で見分ける */
      readonly PluginError: typeof PluginError;
      /** Session.update が他の人の更新とぶつかったときのエラー（PluginError の一種。`instanceof` で見分ける） */
      readonly VersionConflictError: typeof VersionConflictError;
      /** 接続先（API 19）。接続先の URL は見せない */
      readonly session: HostSession;
      /** チャットの口（API 19）。本文のファイルリンクの「開く」を、プラグインに任せる */
      readonly chat: HostChat;
      /** 音の入出力の選択（API v5）。通話のプラグイン向け。環境の違い（Android・デスクトップ）はここで隠す */
      readonly audio: Audio;
      /** 本体の通話（API v8。`addPanel` と `bufferedAmount` は v10）。画面共有などの拡張向け。通話そのもの（参加・ミュート・出力先）は本体の機能で、ここからは状態の読み取りと、参加者どうしのデータの送受信だけ */
      readonly call: Call;
    }

    /** 通話の参加者1人分（API v7〜）。同じ人が2台で入れば2つ */
    type CallParticipant = {
      /** 接続の ID（通話の中で一意。再参加すると変わる） */
      peer: string;
      user: User;
      /** 自分自身 */
      self: boolean;
      /** マイクをミュートしている */
      muted: boolean;
      /** スピーカーミュート（相手の声を消している）中 */
      deafened: boolean;
      /** 音声がつながっている（自分自身は参加できていれば true） */
      connected: boolean;
      /** いましゃべっている */
      speaking: boolean;
      /** デバイスの種類（`smartphone` `tablet` `laptop` `monitor`。不明なら null） */
      device: string | null;
    };

    /** 参加者から届いたデータ（API v8） */
    type CallDataEvent = {
      /** 送ってきた参加者の接続 ID（`CallParticipant.peer`） */
      peer: string;
      user: User;
      /** 送られた JSON の値 */
      payload: unknown;
    };

    /** 通話のバーに足すボタン（API v7〜） */
    type CallButtonOptions = {
      icon: IconName;
      /** 読み上げ・ツールチップの文字 */
      label: string;
      onClick: () => void;
      /** 押されている状態の見た目にする（共有中など） */
      active?: boolean;
      disabled?: boolean;
      /** 表示先（API v12）。既定は both（上部のバーと通話の画面）。view は通話の画面だけ */
      location?: 'both' | 'view';
    };

    type CallButton = {
      /** 渡した項目だけ変える */
      update(patch: Partial<CallButtonOptions>): void;
      /** バーから外す */
      remove(): void;
    };

    /** 通話の画面に足す領域の設定（API v10） */
    type CallPanelOptions = {
      /** 読み上げ用の名前（例: 「画面共有」） */
      label: string;
      /** 並び順（小さいほど上。既定は 0） */
      order?: number;
    };

    /**
     * 通話の画面（「通話を開く」で出る全画面の通話タブ）に、プラグインが足す領域（API v10）。
     * 参加者のアバターの一覧の上に出る。中身は `el` にプラグインが書く。
     */
    interface CallPanel {
      /** 中身を書く要素。通話の画面が開いている間（かつ `visible` の間）だけ文書に入る。外れても中身は保たれる */
      readonly el: HTMLElement;
      /** いま文書に入っている（画面に出ている） */
      readonly mounted: boolean;
      /** 出すか。既定は false（作っただけでは出ない）。通話に参加している間だけ出る */
      readonly visible: boolean;
      setVisible(visible: boolean): void;
      /** 文書に入った・外れたとき（大きさを測り直すなど）。戻り値の関数で外す */
      onMount(cb: (mounted: boolean) => void): Cleanup;
      /** 領域を外す */
      remove(): void;
    }

    /**
     * 本体の通話（API v7、データの送受信は v8、通話の画面の領域と送信待ちの量は v10）。みんな共通の 1 部屋で、参加者の一覧・kick・音声・データの中継はすべてサーバーが行う。
     * コールバックの登録の返り値の関数は、プラグインが外されるときに自動では外れないので、
     * `this.register(...)` に渡して片付ける。
     */
    interface Call {
      /** 参加している（自分が通話にいる） */
      readonly joined: boolean;
      /** 参加者。参加していれば自分（`self: true`）が先頭。参加していなくても、いま通話にいる人が入る */
      readonly participants: CallParticipant[];
      /** 通話に参加する（マイクの許可などの失敗は本体がトーストで表示する） */
      join(): Promise<void>;
      /** 通話から抜ける */
      leave(): void;
      /**
       * 通話の参加者全員（自分以外）に、データをサーバー経由で送る。保存はされない。
       * `payload` は JSON にして 64 KB まで。送りすぎると（目安は 1 秒に 3 MB ほど。音声の分を含む）サーバーが黙って捨てる。
       * `name` は 1〜64 文字で、`audio` は本体が使う。通話に参加していないときは例外
       */
      emit(name: string, payload: unknown): void;
      /** 参加者が `emit` した `name` のデータを受け取る。戻り値の関数で外す */
      onEvent(name: string, cb: (e: CallDataEvent) => void): Cleanup;
      /** 通話の状態が変わったとき（参加・退出・参加者の出入り・ミュート・しゃべり始めなど）。戻り値の関数で外す */
      onChange(cb: () => void): Cleanup;
      /** 通話のバー（画面上部）と通話の画面にボタンを足す。通話に参加している間だけ表示される */
      addButton(opts: CallButtonOptions): CallButton;
      /** 通話の画面（全画面の通話タブ）に領域を足す（API v10）。`remove()` で外す */
      addPanel(opts: CallPanelOptions): CallPanel;
      /**
       * サーバーへまだ送り出せていないバイト数（WebSocket の `bufferedAmount`。API v10）。
       * 回線が細いと増え、そのぶん届くのが遅れる。映像のように新しいものだけが大事なデータは、多いあいだ送るのを待つとよい
       */
      readonly bufferedAmount: number;
    }

    /** 音の出力先（API v5） */
    type AudioOutput = {
      /** `audio.setOutput` に渡す ID（デバイスごとに違う。保存するなら kind と label も覚えておくとよい） */
      id: string;
      /** 表示用の名前（「受話口」「スピーカー」「イヤホン（…）」「Bluetooth（…）」など） */
      label: string;
      /** `earpiece` `speaker` `wired` `bluetooth`（Android）、デスクトップは `other` */
      kind: string;
      /** いま使っているか */
      selected: boolean;
    };

    /** 音の入力（マイク）（API v5） */
    type AudioInput = { id: string; label: string };

    /**
     * 音の入出力の選択（API v5）。使えない環境では一覧が空になる。
     * - Android: 出力先はデバイス全体（通話中のみ）。受話口・スピーカー・有線イヤホン・Bluetooth から選べる。入力は選べない（空）
     * - デスクトップ（Windows・Linux）: `setSinkId` が使えれば、`attach` した要素の出力先を切り替える。入力は `getUserMedia({ audio: { deviceId } })` に渡す
     */
    interface Audio {
      /** 選べる出力先。Android では通話中（`holdBackground` の `microphone`）に呼ぶ */
      listOutputs(): Promise<AudioOutput[]>;
      /** 出力先を切り替える。切り替えられたら true */
      setOutput(id: string): Promise<boolean>;
      /** 選べるマイク。Android では空 */
      listInputs(): Promise<AudioInput[]>;
      /** 音を出す `<audio>` など（`AudioContext` も可）を登録する。デスクトップで、選んだ出力先に出すために使う。戻り値の関数で外す */
      attach(el: HTMLMediaElement | AudioContext): Cleanup;
    }

    /**
     * 本体が投げる例外（API v14）。`code` は機械向けの語。
     * サーバーのエラーは、サーバーの code をそのまま使う（例: `not_found`）。本体側の失敗は次のどれか:
     * `disconnected`（サーバーに届かなかった）、`not_loaded`（読み込まれていない）、`invalid_argument`（値が正しくない）、
     * `not_found`（指定されたものがない）、`stopped`（外された・もう使えない）、`unsupported`（この環境では使えない）、`busy`（他の機能が取得中）、`stop_unconfirmed`（画像取得の停止未確認）、`permission_denied`（権限がない・v15）、`failed`（その他）
     */
    class PluginError extends Error {
      readonly code: string;
      constructor(code: string, message?: string);
    }

    /** Session.update が他の人の更新とぶつかったときのエラー（code は `version_conflict`） */
    class VersionConflictError extends PluginError {
      constructor(message?: string);
    }

    /** 本体の状態（読み取り専用。常に最新） */
    interface App {
      readonly me: User;
      readonly users: User[];
      user(id: string): User | undefined;
      /** 表示名。いなければ「不明なユーザー」 */
      nameOf(id: string): string;
      /** このデバイスの環境（API 19。読み取りのみ。Tauri・OS・Linux のデスクトップの有無） */
      readonly platform: PlatformInfo;
      readonly isMobile: boolean;
      /** 現在のテーマ */
      readonly theme: 'light' | 'dark';
    }

    // ---- Plugin ----

    abstract class Plugin {
      readonly app: App;
      readonly manifest: Manifest;
      readonly sessions: Sessions;
      /** 共有フォルダ（v15）。manifest.json の permissions に `"files"` が必要 */
      readonly files: Files;

      /** 読み込んだときに呼ばれる。ここで add* / register* する */
      onload(): void | Promise<void>;
      /** 外すときに呼ばれる。add* / register* で登録したものは自動で片付くので、それ以外の後始末だけ書く */
      onunload(): void;

      /** 入力欄の `/name` コマンドを足す（補完に出る）。新しく書くなら addCommand の slash を使う */
      addSlashCommand(cmd: SlashCommand): void;
      /** 入力欄の「＋」メニューに項目を足す */
      addComposerAction(action: ComposerAction): void;
      /**
       * コマンドを足す（API v2）。コマンドパレット・設定のホットキーの一覧に出て、
       * hotkey（既定のホットキー）・slash（入力欄の `/name`）からも実行できる
       */
      addCommand(cmd: Command): void;
      /**
       * メッセージの操作に項目を足す（API v9）。メッセージを長押ししたときのメニュー（モバイル）と、
       * デスクトップでメッセージにホバーしたときのツールバーに出る。本体の項目（返信・スレッドを立てる・コピー・編集・削除）と
       * 同じ仕組みで並ぶ（並び順は order。既定では本体の項目のあと、削除の前）
       */
      addMessageAction(action: MessageAction): void;
      /**
       * メッセージの集合を、本体のメッセージ表示（リアクション・返信の表示などもそのまま）で、
       * パネル（デスクトップは右、モバイルは全画面）に出す（API v9）。返り値で中身の差し替え・閉じる操作ができる。
       * 別のパネルを開く・利用者が閉じるなどで閉じたときは onClose が呼ばれる。プラグインを外すと自動で閉じる
       */
      openTimeline(opts: TimelineOptions): TimelineHandle;
      /** 設定画面にプラグインの欄を出す */
      addSettingTab(tab: SettingTab): void;
      /** このプラグインの設定画面を開く（API v6）。設定タブに切り替える */
      openSettings(): void;
      /**
       * アイコンを登録する。以後、アイコン名を受け取るところ（ui.icon、ComposerAction.icon など）で使える。
       * svg は `<svg>` まるごとか、中身だけ（`<path d="..."/>` など）。viewBox は 24x24 を想定し、
       * 既定は `fill="none" stroke="currentColor" stroke-width="2"`（Lucide と同じ）。外すときに自動で消える。
       * 名前は他のプラグインとぶつからないように、プラグイン ID を前に付けるとよい（例: `dice-cup`）
       */
      addIcon(name: IconName, svg: string): void;

      /**
       * view の種類を登録する。type にプラグイン ID と同じ名前を使うと、カードをタップしたときにその view で開く。
       * 型引数 S でセッションの state の型を指定できる。
       */
      registerView<S = unknown>(type: string, factory: (session: Session<S>) => View, options?: ViewOptions): void;
      /**
       * セッションのない view（API 19）。factory には session が null で渡る。ファイルの一覧など、カードを作らない画面に使う。
       * 同じ registerView でも、openView を session なしで呼んだときは null になる。
       */
      registerView(type: string, factory: (session: Session<any> | null) => View, options?: ViewOptions): void;
      /** パネル（モバイルでは全画面）に view を開く */
      openView<S = unknown>(type: string, session: Session<S>): void;
      /** セッションのない view をパネルに開く（API 19。registerView で factory が受けた view を開く） */
      openView(type: string): void;
      /** カードの見た目を独自に描く。省略すると本体の標準のカード */
      registerCardRenderer(render: CardRenderer): void;

      /** 外すときに呼ぶ後始末を登録する */
      register(cleanup: Cleanup): void;
      /** DOM のイベントを登録し、外すときに自動で外す */
      registerDomEvent<K extends keyof WindowEventMap>(
        el: Window,
        type: K,
        cb: (ev: WindowEventMap[K]) => void,
      ): void;
      registerDomEvent<K extends keyof DocumentEventMap>(
        el: Document,
        type: K,
        cb: (ev: DocumentEventMap[K]) => void,
      ): void;
      registerDomEvent<K extends keyof HTMLElementEventMap>(
        el: HTMLElement,
        type: K,
        cb: (ev: HTMLElementEventMap[K]) => void,
      ): void;
      /** setInterval を登録し、外すときに自動で止める（`window.setInterval` の戻り値を渡す） */
      registerInterval(id: number): number;

      /**
       * 古い保存先の値（API 19。読み取り専用）。組み込みの機能から引き継ぐ値で、プラグインが最初に saveData するまでの間だけ入る
       * （そのあとは null。一度きりの取り込みに使う）。プラグインごとに本体が決める。対象でなければ null
       */
      readonly legacyData: unknown;

      /** そのデバイスに保存したプラグインのデータを読む（なければ null） */
      loadData<T = unknown>(): Promise<T | null>;
      /** そのデバイスにプラグインのデータを保存する（JSON にできる値） */
      saveData(data: unknown): Promise<void>;

      /** 通知を送る。session を渡すと、通知から開いたときにそのカードの場所を開く */
      notify(userIds: string[], text: string, opts?: { session?: Session<any> }): Promise<void>;

      /**
       * このプラグインの名前（`name` で変えられる）のボットとして、チャットにメッセージを投稿する（API v5）。
       * 投稿した人（author）は自分のままで、メッセージに bot の印が付く。投稿先はメインチャット。
       * 本文は普通のメッセージと同じ制限（空でなく 10,000 文字まで）。`name` は前後の空白を除いて 40 文字まで。
       * `notify: true` なら、メンションされた人・返信先の人に加えて、投稿が届く全員に通知する（投稿した本人にもボットの名前で1件）（API v6）。
       * 通知の文言はボットの名前で作る。省略（`false`）すると通知は送らない
       */
      /** 失敗が code 'unknown_outcome' のときは送信済みかどうか分からない。再送は plugin が判断する（二重投稿に注意） */
      postMessage(opts: { body: string; name?: string; notify?: boolean }): Promise<void>;

      /**
       * このプラグインの一時的なイベントを、いまつながっている他の人（と自分の別のデバイス）に送る（API v3）。
       * セッションには紐づかず、保存もしない。自分には届かない。届くのはオンラインの人だけで、遅れて来た人には届かない。
       * 宛先は選べず全員に届くので、宛先が要るときは payload に入れて受け取る側で見分ける。payload は 64 KB まで
       */
      broadcast(name: string, payload?: unknown): void;
      /** broadcast を受け取る（API v3）。外すときに自動で外れる。from は送った人 */
      onBroadcast(name: string, cb: (payload: unknown, from: User) => void): Cleanup;
      /**
       * 常時表示のステータス欄（アプリの最上部の帯。通話のバーと同じ枠）に出す要素を足して返す（API v3）。
       * 中身はプラグインが自由に描く。何も入れない（`:empty`）間は隠れる。外すときに自動で消える
       */
      addStatusBarItem(): HTMLElement;
      /**
       * 画面を消したり別のアプリに切り替えたりしても動き続けられるようにする（API v3。通話など）。
       * Android ではフォアグラウンドサービスを動かし、通知欄に「動いています」と出す。
       * デスクトップなど、他の環境では何もしない。戻り値の関数で解除する（外すときにも自動で解除される）。
       * `microphone` を使うときは、先にマイクの許可を得ておく（getUserMedia のあとに呼ぶ）。
       * 戻り値は解除の関数で、`update()` で通知の文言とボタンを差し替えられる（API v4）。
       * `actions` と `onAction` で通知にボタンを付けられる（API v4。Android）
       */
      holdBackground(opts?: BackgroundOptions): Promise<BackgroundHandle>;
    }

    /** 通知のボタン（API v4） */
    type BackgroundAction = {
      /** `onAction` に渡る ID */
      id: string;
      /** ボタンの文言 */
      title: string;
      /**
       * true にすると、アプリの WebView が止まっていて `onAction` を呼べないときに、
       * 通知とサービスをその場で止める（「切断」のように、必ず効かせたいボタン用）。
       * 呼べるときは `onAction` に任せる
       */
      dismiss?: boolean;
    };

    /** `holdBackground` の戻り値。関数として呼ぶと解除する */
    type BackgroundHandle = Cleanup & {
      /** 通知の文言・ボタンを差し替える（渡した項目だけ変わる）。解除したあとは何もしない（API v4） */
      update(patch: BackgroundUpdate): void;
    };

    type BackgroundUpdate = {
      title?: string;
      text?: string;
      /** 空配列にするとボタンを外す */
      actions?: BackgroundAction[];
    };

    type BackgroundOptions = {
      /** マイクを使い続ける（Android の microphone 型のサービス） */
      microphone?: boolean;
      /** 通知欄の題名（省略するとプラグイン名） */
      title?: string;
      /** 通知欄の本文 */
      text?: string;
      /** 通知欄のボタン（最大3つ。API v4。Android だけ。他の環境では何も出ない） */
      actions?: BackgroundAction[];
      /**
       * ボタンが押されたときに呼ばれる（アプリが裏にいても届く。API v4）。
       * 複数のプラグインが同時に頼んだときは、通知に出ている（最後に頼んだ）ものにだけ届く
       */
      onAction?: (id: string) => void;
    };

    // ---- 入力欄 ----

    type SlashCommand = {
      /** `/` に続く名前（英小文字・数字・ハイフン） */
      name: string;
      /** 補完に出る説明 */
      description: string;
      /** 補完に出すアイコン（省略するとプラグインのアイコン） */
      icon?: IconName;
      /** 引数の書き方のヒント（例: "[個数]d[面数]"） */
      args?: string;
      /** 引数の候補を出す（任意）。input はコマンド名のあとに打った文字列（先頭の空白は除く） */
      suggestArgs?: (input: string) => Suggestion[];
      /**
       * 送信したときに呼ばれる。メッセージとしては送られない。
       * 例外を投げる（Promise が reject される）と、本体がエラーのトーストを出す。
       */
      run(ctx: SlashContext): void | Promise<void>;
    };

    type Suggestion = {
      /** 選んだときに入る文字列 */
      value: string;
      /** 候補の表示（省略すると value） */
      label?: string;
      description?: string;
    };

    type SlashContext = {
      /** コマンド名のあとの文字列（前後の空白は除く。なければ空文字列） */
      args: string;
    };

    type ComposerAction = {
      id: string;
      label: string;
      /** アイコン（省略するとプラグインのアイコン）。独自の SVG は addIcon で登録してから名前で指定する */
      icon?: IconName;
      run(): void | Promise<void>;
    };

    /** メッセージ（API v9）。本体が渡すもの。プラグインが作るものではない（addMessageAction の when / run や app から受け取って使う） */
    type Message = {
      readonly id: string;
      readonly author_id: string;
      /** 返信なら返信先のメッセージの ID */
      readonly reply_to: string | null;
      /** Markdown サブセットの生テキスト。メンションは `<@user_id>` */
      readonly body: string;
      readonly reactions: readonly { emoji: string; user_ids: readonly string[] }[];
      readonly created_at: number;
      readonly edited_at: number | null;
      /** プラグインのカードなら入る（本文は空） */
      readonly card: unknown | null;
      /** プラグインがボットとして投稿したなら入る */
      readonly bot: { plugin: string; name: string } | null;
      readonly attachments: readonly unknown[];
      readonly reply_preview: unknown | null;
    };

    type MessageAction = {
      /** プラグインの中で一意な ID */
      id: string;
      /** 表示名（メニューの文字・ツールバーのツールチップ） */
      label: string;
      /** アイコン（省略するとプラグインのアイコン）。独自の SVG は addIcon で登録してから名前で指定する */
      icon?: IconName;
      /** 出す場所。menu は長押しのメニュー、toolbar はホバーのツールバー。省略すると both */
      placement?: 'menu' | 'toolbar' | 'both';
      /** 注意の色にする（削除など） */
      danger?: boolean;
      /**
       * 並び順（小さいほど前）。省略すると 1000。本体の項目は 返信 200・スレッド 300・コピー 400・編集 500・削除 9000
       * （リアクションはツールバーの先頭 100）。同じ順なら登録した順
       */
      order?: number;
      /** このメッセージに出すか。省略すると常に出す（送信中の仮表示には出さない）。例外を投げると出さない */
      when?(msg: Message): boolean;
      /** 選ばれたとき。例外は本体がトーストで表示する */
      run(msg: Message): void | Promise<void>;
    };

    type TimelineOptions = {
      /** パネルの題名 */
      title: string;
      /** 題名の横のアイコン（省略するとメッセージのアイコン） */
      icon?: IconName;
      /**
       * 出すメッセージ（この並びのまま）。本体が読み込んでいるものは常に最新（リアクション・編集）に差し替わる。
       * messageIds とはどちらか一方
       */
      messages?: Message[];
      /**
       * 出すメッセージの ID（この並びのまま）。本体が読み込み済みのメッセージだけ解決され、
       * 読み込まれていないもの・削除されたものは飛ばされる。リアクションなどは常に最新
       */
      messageIds?: string[];
      /** 字下げの深さ（メッセージの ID → 0 以上の整数）。ツリーを見せたいときに使う。省略は 0 */
      depths?: Record<string, number>;
      /** メッセージが 0 件のときの文言 */
      empty?: string;
      /** パネルが閉じたとき（利用者が閉じた・別のパネルに替わった・close()・プラグインを外した）に 1 回呼ばれる */
      onClose?(): void;
    };

    type TimelineHandle = {
      /** 題名・アイコン・メッセージ・字下げを差し替える（渡した項目だけ変わる。messages と messageIds はどちらか一方） */
      update(patch: Partial<Omit<TimelineOptions, 'onClose'>>): void;
      /** 閉じる（何度呼んでもよい） */
      close(): void;
      /** 閉じたあとは true */
      readonly closed: boolean;
    };

    type Command = {
      /** プラグインの中で一意な ID。利用者のホットキーの設定は `<プラグイン ID>:<id>` で保存される */
      id: string;
      /** 表示名（コマンドパレット・設定のホットキーの一覧に出る） */
      name: string;
      /** アイコン（省略するとプラグインのアイコン） */
      icon?: IconName;
      /**
       * 既定のホットキー。例: "Mod+Shift+D"（Mod は Ctrl）。
       * 利用者は設定で変えたり外したりできる。デスクトップだけ（Android では効かない）
       */
      hotkey?: string;
      /** 入力欄の `/name` としても使えるようにする（英小文字・数字・ハイフン）。省略するとスラッシュコマンドにしない */
      slash?: string;
      /** スラッシュコマンドの補完に出す説明（省略すると name） */
      description?: string;
      /** スラッシュコマンドの引数の書き方のヒント（例: "[個数]d[面数]"） */
      args?: string;
      /** スラッシュコマンドの引数の候補を出す（任意） */
      suggestArgs?: (input: string) => Suggestion[];
      /**
       * 実行したときに呼ばれる。例外を投げる（Promise が reject される）と、本体がエラーのトーストを出す。
       * ctx は API v2 から（v1 の本体では引数なしで呼ばれる）
       */
      run(ctx: CommandContext): void | Promise<void>;
    };

    type CommandContext = {
      /** スラッシュコマンドならコマンド名のあとの文字列（前後の空白は除く）。ホットキー・パレットからは空文字列 */
      args: string;
      /** どこから実行したか */
      via: 'hotkey' | 'palette' | 'slash';
    };

    // ---- 設定 ----

    type SettingTab = {
      /** 設定画面に描く。表示のたびに空の containerEl で呼ばれる */
      display(containerEl: HTMLElement): void;
      /** 閉じたときに呼ばれる（任意） */
      hide?(): void;
    };

    // ---- view ----

    interface View {
      /**
       * 開いたときに呼ばれる。containerEl に描く。
       * panel でパネルの上部（題名・アイコン）をあとから変えられる
       */
      onOpen(containerEl: HTMLElement, panel: ViewPanel): void | Promise<void>;
      /** 閉じたとき（プラグインを外すときも）に呼ばれる。onChange などの購読はここで外す */
      onClose?(): void;
      /** パネルの上部に出す題名（省略するとプラグイン名。空文字列なら出さない） */
      title?: string;
      /** パネルの上部に出すアイコン（省略するとプラグインのアイコン。空文字列なら出さない） */
      icon?: IconName;
    }

    /** view を出しているパネル */
    interface ViewPanel {
      /** 題名を変える。null で既定（View.title → プラグイン名）に戻す。空文字列なら出さない */
      setTitle(title: string | null): void;
      /** アイコンを変える。null で既定（View.icon → プラグインのアイコン）に戻す。空文字列なら出さない */
      setIcon(icon: IconName | null): void;
    }

    type CardRenderer = (el: HTMLElement, card: CardData) => void;

    type CardData = {
      sessionId: string;
      title: string;
      text: string;
    };

    // ---- セッション ----

    type Card = { title: string; text: string };

    /** 共有フォルダのゴミ箱の 1 件か、その中の位置（API 19。ゴミ箱の表示用） */
    type SharedTrashNode = { kind: 'root' } | { kind: 'item'; entry: SharedTrashEntry } | { kind: 'descendant'; id: string };

    /** 共有フォルダの項目（`/api/shared`。API v15）。サーバーの SharedEntry と同じ形（`size`・`modified` は数）。 */
    type SharedEntry = {
      /** 添付の ID（`attachments/` の中の項目。API 19。`files.url(entry)` が使う） */
      file_id: string | null;
      /** ゴミ箱の中の項目だけ（API 19） */
      trash?: SharedTrashNode;
      /** 名前（最後の区切りの後ろ） */
      name: string;
      /** 共有フォルダからの相対パス（`docs/a.txt`） */
      path: string;
      kind: 'file' | 'dir';
      /** ファイルの大きさ（バイト）。フォルダは 0 */
      size: number;
      /** 更新された時刻（ミリ秒、UNIX 時間） */
      modified: number;
      /** 添付の種類（`attachments/` の中だけ） */
      mime: string | null;
      /** 添付のメッセージ ID（`attachments/` の中だけ） */
      message_id: string | null;
    };

    /** 共有フォルダのゴミ箱の項目（API 19。`GET /api/shared-trash` と同じ形。id は不透明な文字列） */
    type SharedTrashEntry = {
      id: string;
      /** 削除されたときの共有フォルダからの相対パス */
      original_path: string;
      kind: 'file' | 'dir';
      /** ファイルの大きさ（バイト）。フォルダは配下の合計 */
      size: number;
      /** ゴミ箱へ入れた時刻（ミリ秒、UNIX 時間） */
      deleted_at: number;
      /** `.trash/` の中での完全な相対パス（仮想の名前空間が有効なときだけ） */
      trash_path?: string;
    };

    /** フォルダ・ファイルの大きさ（API 19）。files は配下のファイル数、dirs は配下のフォルダ数（自身は含まない） */
    type SharedSize = { size: number; files: number; dirs: number };

    /** 共有フォルダの機能の有無（API 19）。置き場所ごとに本体が決める */
    type SharedCaps = {
      trash: boolean;
      restore: boolean;
      /** 読み取り専用の添付のフォルダ名（なければ null） */
      attachmentsDir: string | null;
    };

    /** 接続先の変化（API 19） */
    interface HostSession {
      /** 接続先のサーバーが変わったとき（旧サーバーのキャッシュを捨てるため）に呼ぶ。解除関数を返す。プラグインが外れると自動で解除 */
      onServerChange(cb: () => void): Cleanup;
    }

    /** チャットの口（API 19） */
    interface HostChat {
      /**
       * 本文のファイルリンク（共有フォルダのファイル）の「開く」を、プラグインに任せる（API 19）。
       * 1 つだけ（後から登録したものが勝つ）。登録が無ければ本体の既定（保存・拡大表示）。handle には、リンクのパスと別名（無ければ null）が渡る。
       * 外すときは戻り値の関数（プラグインを外すときに this.register で登録すると、自動で外れる）
       */
      registerLinkOpener(handle: (path: string, alias: string | null) => void): Cleanup;
    }

    /** クリップボードの中身（文字・画像が有るか）。読めなければ 'unknown' */
    type ClipboardPeek = { text: boolean; image: boolean } | 'unknown';

    /** このデバイスの環境（API 19。読み取りのみ） */
    interface PlatformInfo {
      /** Tauri（デスクトップ・Android の本体）か */
      readonly tauri: boolean;
      /** 'windows'・'linux'・'android' など（分からなければ空文字） */
      readonly os: string;
      /** Linux のデスクトップ（Tauri）か */
      readonly linuxDesktop: boolean;
    }

    /** 拡大表示の 1 件（API 19）。kind は 'image'（既定）か 'pdf'。downloadUrl を省くと src を使う */
    type LightboxItemOptions = { src: string; alt: string; downloadUrl?: string; kind?: 'image' | 'pdf' | (string & {}) };

    /** ナビバーの項目（API 19）。項目は、利用者が設定で並べる（コマンドと同じ扱い）。選ぶと onOpen を呼ぶ */
    /**
     * ナビバーの項目（API 19）。コマンドとして登録される（パレットに出て、利用者がナビバーの設定で追加できる。自動では出ない）。
     * `view` を渡すと、選んだときにその view をパネルに開く。`onOpen` は選んだときに呼ぶ（view と両方でもよい）。
     * badge は未対応（出さない）。
     */
    /**
     * view の登録の任意の設定（API 20）。layout: 'full' は、view を主の場所いっぱいに開く（チャット・設定・通話の代わり。ナビバーは残る。
     * 見出し（戻る・閉じる）は出ない。上端の安全域（ステータスバー・ノッチ）は本体が 1 回だけ空ける。view は安全域を足さない（view の中の .top-bar は space-2 の余白だけになる）。省略すると従来どおり（パネル）
     */
    type ViewOptions = { layout?: 'full' };

    type NavItemOptions = { id: string; label: string; icon: IconName; view?: string; onOpen?(): void; badge?: number | string | null };

    /** ナビバーの項目の操作（API 19） */
    interface NavItemHandle {
      /** 右上の数字など（0・空・null は出さない） */
      setBadge(badge: number | string | null): void;
      /** 項目を外す（何度呼んでもよい） */
      close(): void;
    }

    /** 本体の OS ドロップ（API 19。explorer-kit の osDrop と同じ形）。プラグインが view を出している間だけ listen する */
    type OsDropEntry = { rel: string; dir: true } | { rel: string; dir: false; size: number; read: () => Promise<Blob> };
    type NativeDropEvent = { type: 'enter' | 'over' | 'drop' | 'leave'; paths: string[]; position: { x: number; y: number } | null; own?: boolean; dragId?: string };
    type OwnDropEvent = { dragId: string; position: { x: number; y: number } | null };
    type OsDropEvent = { id: number | null; error?: string | null; position: { x: number; y: number } | null };
    interface OsDropPort {
      listenNative(handler: (ev: NativeDropEvent) => void): Promise<Cleanup>;
      listen(handler: (ev: OsDropEvent) => void): Promise<Cleanup>;
      listenOwnDrop?(handler: (ev: OwnDropEvent) => void): Promise<Cleanup>;
      entries(id: number): Promise<{ entries: OsDropEntry[]; skipped: string[] }>;
      release(id: number): Promise<void>;
      rootsOf(dt: DataTransfer | null | undefined): FileSystemEntry[];
      entriesFromRoots(roots: FileSystemEntry[]): Promise<OsDropEntry[]>;
    }

    /** トーストの操作（API 19） */
    type ToastAction = { label: string; run(): void };

    /**
     * 共有フォルダ（v15）。全員で共有する 1 つのフォルダ。パスは相対で、区切りは `/`。
     * `..`・空の区切り・`.`・Windows で使えない文字などは本体かサーバーが拒否する（`forbidden`）。
     * `attachments/` は読み取り専用（投稿された添付が並ぶ）。
     * すべて manifest.json の permissions に `"files"` が必要（なければ `permission_denied`）。
     * 失敗は PluginError で、code はサーバーの code（`not_found` `forbidden` `exists` `parent_missing` `too_large` `insufficient_storage`）。
     */
    interface Files {
      /** フォルダの中身（省略か空文字で直下） */
      list(path?: string): Promise<SharedEntry[]>;
      /** 1 つの項目の情報（なければ `not_found`） */
      stat(path: string): Promise<SharedEntry>;
      /** ファイルの中身（Blob。文字なら `(await files.read(p)).text()`）。フォルダは `invalid_argument` */
      read(path: string): Promise<Blob>;
      /** 作成・上書き。親のフォルダがなければ `parent_missing` */
      write(path: string, data: Blob | ArrayBuffer | string): Promise<SharedEntry>;
      /** フォルダを作る */
      mkdir(path: string): Promise<SharedEntry>;
      /** 削除（フォルダは中身ごと） */
      remove(path: string): Promise<void>;
      /** 移動・名前の変更。`overwrite: true` で同名のファイルを上書きする（既定は同名があれば `exists`。フォルダへの上書きは `forbidden`） */
      move(from: string, to: string, opts?: { overwrite?: boolean }): Promise<SharedEntry>;
      /** コピー。`overwrite` の仕様は move と同じ */
      copy(from: string, to: string, opts?: { overwrite?: boolean }): Promise<SharedEntry>;
      /** 共有フォルダの変更（どのデバイスの変更でも）。cb は `{ path }`（変わった項目の相対パス）。解除関数を返す。プラグインが外れると自動で解除 */
      onChange(cb: (ev: { path: string }) => void): Cleanup;

      // ---- API 19 ----
      /**
       * <img>・<a> で使える URL（同期。API 19）。entry の項目から本体が決める（添付は ID の URL、縮小版は thumb、ゴミ箱の中はパスの URL）。
       * entry は files.list などが返した項目をそのまま渡す
       */
      url(entry: SharedEntry, opts?: { thumb?: boolean }): string;
      /** アップロード（作成・上書き）。onProgress は送った量と全体（バイト）。signal で中止できる（中止は AbortError） */
      upload(
        path: string,
        data: Blob,
        opts?: { onProgress?: (sent: number, total: number) => void; signal?: AbortSignal },
      ): Promise<SharedEntry>;
      /** フォルダ（またはファイル）の大きさ。path を省くと共有フォルダ全体 */
      size(path?: string): Promise<SharedSize>;
      /** この置き場所の機能（同期）。trash が偽のときは trash 系が unsupported を投げる */
      caps(): SharedCaps;
      /** ゴミ箱の一覧（caps().trash が真のとき） */
      trashList(): Promise<SharedTrashEntry[]>;
      /** ゴミ箱へ入れる（フォルダは中身ごと） */
      trash(path: string): Promise<SharedTrashEntry>;
      /** ゴミ箱から元の場所へ戻す（同名があれば exists） */
      restore(id: string): Promise<SharedEntry>;
      /** ゴミ箱から完全に消す（元に戻せない） */
      purge(id: string): Promise<void>;
      /**
       * Optional (API 21, Android): start a deferred cross-app read-only drag for shared files.
       * Downloads only run when an external receiver calls openFile(). Dropping inside the same app
       * triggers no download.
       */
      dragOut?(
        items: readonly SharedEntry[],
        opts?: {
          dragId?: string;
          begin?: () => boolean;
          cardMetrics?: { textSize: number; iconSize: number; fontFamily?: string; fontWeight?: string };
        },
      ): Promise<void>;
    }

    interface Sessions {
      /** セッションを作り、カードをチャットに流す */
      create<S = unknown>(opts: { state: S; card: Card }): Promise<Session<S>>;
      /** セッションを読む（同じ ID なら同じオブジェクトを返す） */
      get<S = unknown>(id: string): Promise<Session<S>>;
    }

    interface Session<S = unknown> {
      readonly id: string;
      readonly plugin: string;
      readonly createdBy: string;
      readonly messageId: string;
      /** 最新の state（他の人の更新も反映される） */
      readonly state: S;
      readonly version: number;
      readonly card: Card;
      /**
       * いまこのセッションのビューを開いている人のユーザー ID（自分を含む。API v14）。
       * 開いた・閉じたのは本体が通知する（プレゼンス）。他の人の分も、変わるたびに届く
       */
      readonly viewers: string[];

      /**
       * state（とカード）を保存する。読み込んだときから他の人が更新していたら
       * VersionConflictError で失敗する。そのときは state / version がすでに最新になっているので、
       * 最新の state で考え直して再試行する。
       * 成功すると state / version / card が新しいものになり、onChange も呼ばれる。
       */
      update(state: S, opts?: { card?: Card }): Promise<void>;
      /** 他の人（または自分）が更新したときに呼ばれる */
      onChange(cb: (session: Session<S>) => void): Cleanup;
      /** viewers が変わったときに呼ばれる（API v14） */
      onViewers(cb: (viewers: string[]) => void): Cleanup;
      /** 保存しない一時的なイベントを、他のメンバーに送る */
      emit(name: string, payload?: unknown): void;
      /** 一時的なイベントを受け取る */
      on(name: string, cb: (payload: unknown, from: User) => void): Cleanup;
    }

    // ---- UI 部品 ----
    // 詳しくは docs/plugins/ui.md。見た目は本体のグローバルの CSS クラスで、本体の部品と同じ DOM を作る

    type ButtonOptions = {
      /** ghost は枠も背景もなく、ホバーで背景に色を付ける（`.btn.ghost`） */
      variant?: 'default' | 'primary' | 'danger' | 'ghost';
      onClick?: () => void;
      disabled?: boolean;
    } & (
      | {
          /** ボタンの文字 */
          text: string;
          /** 文字の左に出すアイコン */
          icon?: IconName;
          /** 読み上げ用の名前（省略すると text） */
          label?: string;
        }
      | {
          text?: undefined;
          /** アイコンだけのボタン（`.btn-icon-only`） */
          icon: IconName;
          /** 読み上げ用の名前（アイコンだけのときは必須） */
          label: string;
        }
    );

    type IconOptions = {
      /** 大きさ（px）。既定は 24 */
      size?: number;
      /** 足すクラス */
      class?: string;
      /** 読み上げ用の名前。省略すると飾り（aria-hidden） */
      label?: string;
    };

    type SegmentedOption = {
      value: string;
      label: string;
      icon?: IconName;
    };

    type NavBarItem = {
      id: string;
      label: string;
      icon: IconName;
      /** 右上に出す数字など（0・空文字列・null なら出さない） */
      badge?: number | string | null;
    };

    /** 中身（`children`）。文字列は文字として入る（HTML としては読まない） */
    type UiChildren = string | Node | ReadonlyArray<string | Node>;

    interface IconButtonOptions {
      /** 読み上げ用の名前（必須） */
      label: string;
      icon?: IconName;
      /** アイコンの大きさ（px）。既定は 18 */
      iconSize?: number;
      /** 押されている状態（`.active`） */
      active?: boolean;
      disabled?: boolean;
      class?: string;
      /** アイコンのあとに足す中身 */
      children?: UiChildren;
      onClick?: () => void;
    }

    interface SectionOptions {
      title: string;
      class?: string;
      children?: UiChildren;
    }

    interface StatusLineOptions {
      /** 既定は `default` */
      kind?: 'default' | 'muted' | 'ok' | 'accent' | 'warn' | 'error';
      icon?: IconName;
      /** 回るアイコンを出す（`icon` より優先） */
      busy?: boolean;
      class?: string;
      children?: UiChildren;
    }

    interface SliderOptions {
      /** 読み上げ用の名前（必須。見える名前は `ui.setting` などで横に出す） */
      label: string;
      value?: number;
      /** 既定は 0 */
      min?: number;
      /** 既定は 100 */
      max?: number;
      step?: number;
      /** 右に出す値の書き方。例: `(v) => v + '%'` */
      format?: (value: number) => string;
      disabled?: boolean;
      class?: string;
      /** 動かしている間 */
      onInput?: (value: number) => void;
      /** 離したとき */
      onChange?: (value: number) => void;
    }

    interface MenuItemOptions {
      text: string;
      icon?: IconName;
      danger?: boolean;
      /** 押せない（グレーになる）。`reason` は項目名の下に小さく出る */
      disabled?: boolean;
      reason?: string;
      /** 選んだとき（メニューは先に閉じる） */
      onClick?: () => void;
    }

    interface MenuOptions {
      /** メニューを出す位置の基準の要素（このボタンの下に開く） */
      anchor: HTMLElement;
      /** 1 つ以上 */
      items: MenuItemOptions[];
      /** `start`（既定）は基準の左端にそろえ、`end` は右端にそろえる。画面の端からはみ出すときは本体が収める */
      align?: 'start' | 'end';
      /** 読み上げ用の名前 */
      label?: string;
      /** 項目を選ばずに閉じたとき（外側の押下・戻る操作）。`close()` や項目の選択では呼ばれない */
      onClose?: () => void;
    }

    interface ModalOptions {
      title: string;
      /** 幅（px）。既定は 420（画面が狭いときは収まる） */
      width?: number;
      /** 本文 */
      children?: UiChildren;
      /** 下に並べるボタン（`ui.button` と同じオプション）。押しても自動では閉じない（処理の中で `close()`） */
      actions?: ButtonOptions[];
      /** Esc・外側の押下・戻る操作で閉じたとき（閉じたあとに呼ばれる）。`close()` では呼ばれない */
      onClose?: () => void;
    }

    /** 開いているメニュー・モーダル */
    interface UiOverlay {
      /** 閉じる（何度呼んでもよい。`onClose` は呼ばれない）。`this.register(overlay.close)` で、プラグインを外すときに閉じられる */
      close(): void;
      readonly closed: boolean;
    }

    interface Ui {
      /** アイコンの <svg>（`.icon`）。Lucide の名前・`disnans-logo`・addIcon で登録した名前を使える */
      icon(name: IconName, opts?: IconOptions): SVGSVGElement;
      /** 本体と同じ見た目のボタン（`.btn`）。文字だけ・アイコン+文字・アイコンだけ（`.btn-icon-only`） */
      button(opts: ButtonOptions): HTMLButtonElement;
      /** トグルスイッチ（`.toggle`） */
      toggle(opts: { value: boolean; onChange?: (value: boolean) => void; label?: string }): HTMLElement;
      /** 1行の入力欄（`.input`） */
      input(opts?: { value?: string; placeholder?: string; onChange?: (value: string) => void }): HTMLInputElement;
      /** 横に並んだ選択肢から1つを選ぶボタン（`.segmented`）。選ぶと見た目も切り替わる */
      segmented(opts: {
        options: SegmentedOption[];
        value: string;
        onChange?: (value: string) => void;
        /** 読み上げ用の名前 */
        label?: string;
      }): HTMLElement;
      /** タブのバー（`.nav-bar`。本体の下のナビゲーションと同じ見た目）。選ぶと見た目も切り替わる */
      navbar(opts: {
        items: NavBarItem[];
        selected?: string;
        onSelect?: (id: string) => void;
        /** 読み上げ用の名前 */
        label?: string;
      }): HTMLElement;
      /** 横の区切り線（`.divider`） */
      divider(): HTMLHRElement;
      /** 枠のない、アイコンだけのボタン（`.icon-btn`）。API v18 */
      iconButton(opts: IconButtonOptions): HTMLButtonElement;
      /** 設定のセクション（`.setting-section`。区切り線 + 見出し + 中身）。API v18 */
      section(opts: SectionOptions): HTMLElement;
      /** アイコン付きの 1 行の状態表示（`.status-line`）。API v18 */
      statusLine(opts?: StatusLineOptions): HTMLElement;
      /** 範囲のスライダー（`.slider`。右に今の値）。API v18 */
      slider(opts: SliderOptions): HTMLElement;
      /**
       * ポップアップのメニューを `anchor` の下に開く（API v18）。項目を選ぶと閉じてから `onClick` を呼ぶ。
       * 外側を押す・戻る操作では、閉じて `onClose` を呼ぶ。プラグインを外すと、開いたままでも閉じる
       */
      menu(opts: MenuOptions): UiOverlay;
      /**
       * モーダルのダイアログを開く（API v18）。Esc・外側（幕）の押下・戻る操作では、閉じて `onClose` を呼ぶ。
       * ボタンの処理の中などで閉じるには、戻り値の `close()`。プラグインを外すと、開いたままでも閉じる
       */
      modal(opts: ModalOptions): UiOverlay;
      /** 設定の1行（アイコン・名前・説明と、右側の操作）を containerEl の末尾に足して返す（`.setting-row`） */
      setting(
        containerEl: HTMLElement,
        opts: { name: string; description?: string; icon?: IconName; control?: HTMLElement },
      ): HTMLElement;
      /**
       * 戻る操作（Android の戻るボタン・ジェスチャー、PC の Alt+←）で閉じる層を足す（API v9）。
       * 戻る操作のたびに、本体の層（パネルなど）より先に、足した新しいものから 1 つずつ `handler` が呼ばれる。
       * 閉じたら戻り値の関数で外す（外さずに残した層は、次の戻る操作でも呼ばれる）
       */
      onBack(handler: () => void): Cleanup;
      /**
       * 没入モード（API v9）。Android でステータスバーとナビゲーションバーを隠す（端からスワイプすると一時的に出る）。
       * Android の WebView には Fullscreen API が無いので、全画面の表示に使う。
       * ネイティブで切り替えたら true。それ以外の環境（デスクトップ）では何もせず false なので、`requestFullscreen` を使う
       */
      setImmersive(on: boolean): Promise<boolean>;
      /** トースト */
      toast(text: string, kind?: 'info' | 'error', action?: ToastAction): void;
      /** 確認ダイアログ。OK なら true。okLabel の既定は「OK」、ngLabel（取り消すボタン）の既定は「キャンセル」 */
      confirm(opts: { title: string; body?: string; okLabel?: string; ngLabel?: string; danger?: boolean }): Promise<boolean>;

      // ---- API 19 ----
      /**
       * ナビバーの項目を登録する（API 19）。コマンドとして登録される（パレットに出て、利用者がナビバーの設定で追加する。自動では出ない）。
       * view を渡すと選んだときにその view をパネルに開く。badge と setBadge は未対応。
       * id は本体の中で一意（`<プラグインID>:<名前>` の形を推奨）。戻り値の close で外す。プラグインを外すときは this.register で外すと安全
       */
      navItem(opts: NavItemOptions): NavItemHandle;
      /** 拡大表示を開く（画像・PDF）。gallery を渡すと前後をたどれる（呼ぶたびに今の一覧を返す） */
      openLightbox(item: LightboxItemOptions, gallery?: () => LightboxItemOptions[]): void;
      /**
       * PDF の 1 ページ目のサムネイルを el の中に描く（本体の部品）。source は URL（files.url など）。
       * 戻り値の関数で外す（プラグインが外れると自動で外れる）
       */
      renderPdfThumb(el: HTMLElement, source: string, opts?: { key?: string }): Cleanup;
      /** チャットの検索を開く（API 19）。query を渡すと、その語で検索する */
      openSearch(query?: string): void;
      /** クリップボード（API 19）。ユーザーの操作の中から呼ぶこと */
      readonly clipboard: {
        copyText(text: string): Promise<boolean>;
        readText(): Promise<string | null>;
        /** 画像（Linux の WebView の代わりの経路も含む。無ければ null） */
        readImage(): Promise<Blob | null>;
        /** 中身の種類（文字・画像が有るか。読めなければ 'unknown'） */
        peek(): Promise<ClipboardPeek>;
        /** 文字を貼り付けて作るファイルの名前（例: clipboard-20261025-061230.txt） */
        textName(): string;
      };
      /**
       * 本体の保存で、リンク（url は files.url などで作った本体のサーバーの URL）を保存する（API 19）。
       * Tauri では直接保存（トーストつき）。ブラウザでは <a download>。サーバーの URL 以外の保存は saveBlob を使う
       */
      download(req: { url: string; name: string }): Promise<void>;
      /** リンクの押しを、本体の保存に差し替える（差し替えたら true。ev の既定の動きは止まる）。右クリックなどは止めない */
      interceptDownload(ev: MouseEvent, req: { url: string; name: string }): boolean;
      /**
       * ファイルを保存する（API 19）。ブラウザは <a download>。Tauri（デスクトップ・Android）では未対応で、unsupported を投げる
       * （Blob を保存する本体の API がまだ無い。サーバーの URL の保存は別の経路）
       */
      saveBlob(blob: Blob, name: string): Promise<void>;
      /**
       * 共有フォルダからファイルを選ぶ（API 19）。画面に選ぶ一覧が開く。選んだ項目を返し、取り消しは null。
       * folderOnly なら、フォルダだけを選ぶ。multiple なら複数を選べる。
       */
      pickSharedFiles(opts?: { multiple?: boolean; folderOnly?: boolean }): Promise<SharedEntry[] | null>;
      /** OS からのドロップの口（API 19）。explorer-kit の osDrop と同じ形。プラグインが view を出している間だけ listen する */
      readonly osDrop: OsDropPort;
      /** チャットからフォルダへ持っていくドラッグの型（API 19。本体の値と同じ） */
      readonly dragType: string;
    }
  }
}
