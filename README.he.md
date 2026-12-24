*[English](README.md) · עברית*

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/wordmark-dark.svg">
    <img src="docs/assets/wordmark-light.svg" alt="multi-mail MCP" width="520">
  </picture>
</p>

# multi-mail MCP

שרת MCP לכמה תיבות Gmail במקביל — חיפוש, קריאה, טיוטות ושליחה — עבור **Claude Desktop**, **Claude Code** ו-**ChatGPT**.

- **stdio** (`dist/server.js`) — ל-Claude Desktop ול-Claude Code, רץ מקומית.
- **Streamable HTTP** (`dist/http.js`) — ל-ChatGPT (ולכל לקוח שמתחבר ב-URL), מוגן בטוקן.

מגרסה 0.5.0 השרת ב-stdio תומך גם בגרסה 2026-07-28 של פרוטוקול MCP. לקוחות עם גרסה קודמת עובדים כמו קודם, בשני המצבים.

**אתר:** [עמוד הפרויקט ב-bdtech.app](https://www.bdtech.app/open-source/multi-mail?utm_source=github) (באנגלית)

**מאמר:** הסיפור שמאחוריו, עם ההשוואה והדוגמאות: **[שרת MCP אחד לכל חשבונות ה-Gmail, ב-Claude וב-ChatGPT](https://www.bdtech.app/he/blog/multi-mail?utm_source=github)**.

## כלים

| כלי | מה עושה |
|---|---|
| `list_accounts` | החשבונות המחוברים והכינויים שלהם |
| `search_emails` | חיפוש בתחביר Gmail בתיבה אחת, או בכולן עם `account="all"` |
| `read_email` | הודעה מלאה: כותרות, גוף כטקסט (HTML מומר), שמות קבצים מצורפים |
| `read_thread` | שרשור שלם |
| `list_labels` | תוויות/תיקיות של תיבה |
| `create_draft` | טיוטה (חדשה או תשובה) — לא נשלחת. אפשר לצרף קבצים ([למטה](#צירוף-קבצים)) |
| `send_email` | שליחה מיידית (חדשה או תשובה). אפשר לצרף קבצים ([למטה](#צירוף-קבצים)) |
| `list_drafts` / `send_draft` | טיוטות ממתינות / שליחת טיוטה |
| `get_attachment` | מוריד קובץ מצורף אחד: טקסט ו-PDF חוזרים כטקסט, ותמונות כתמונה. כל השאר, וגם PDF סרוק, נשמרים ב-`~/.multi-mail/attachments` |
| `modify_labels` | מוסיף או מסיר תוויות להודעות או לשרשור: סימון כנקרא או כלא נקרא, ארכוב, כוכב, שיוך לתווית. רק בחשבונות שחוברו עם `--labels` |
| `create_label` | יוצר תווית (`Projects/Acme` יוצר קינון). רק בחשבונות שחוברו עם `--labels` |
| `list_events` | אירועי יומן בין שני זמנים, בכל היומנים שמוצגים ב-Google Calendar, לחשבון אחד או לכולם. רק בחשבונות שחוברו עם `--calendar` |
| `find_free_time` | חלונות פנויים באורך מבוקש בשעות העבודה, בבדיקה מול כל היומנים של כל החשבונות שהיומן מופעל בהם |
| `create_event` | יוצר אירוע ביומן שלך בלבד. אף אחד לא מוזמן ולא נשלח שום מייל |
| `search` / `fetch` | חיפוש בכל התיבות וקריאת הודעה אחת, בצורה ש-ChatGPT מצפה לה |

בכל כלי הפרמטר `account` מקבל כתובת מלאה, כינוי (`work`), או את החלק שלפני ה-@. כשיש רק חשבון אחד אפשר להשמיט אותו; `MULTI_MAIL_DEFAULT` קובע ברירת מחדל.
תשובה (`reply_to_message_id`) נכנסת לשרשור הנכון וממלאת לבד נמען ונושא; `reply_all` מוסיף את כל הנמענים המקוריים.

**הרשאות:** כברירת מחדל `gmail.readonly` + `gmail.compose`. השרת **לא יכול למחוק** מייל, להעביר לאשפה או לשנות הגדרות.
- **היומן מופעל לפי בחירה, לכל חשבון בנפרד** (`add --calendar`). זה מוסיף את ההרשאות `calendar.readonly` ו-`calendar.events`. השרת קורא אירועים וזמינות, ויוצר אירועים ביומן שלך בלי להזמין אף אחד. אין בו כלי לשינוי או מחיקה של אירוע. כלי היומן מופיעים רק כשלפחות חשבון אחד מחובר עם יומן. זמנים נקראים לפי אזור הזמן של כל יומן. אם יומן מוגדר לא נכון (בחשבון גוגל חדש ברירת המחדל היא לעיתים קרובות UTC), מגדירים `MULTI_MAIL_TZ=Asia/Jerusalem` או מעבירים לכלי `time_zone`.
- **תוויות מופעלות לפי בחירה, לכל חשבון בנפרד** (`add --labels`). זה מוסיף את ההרשאה `gmail.modify`, שברמת גוגל מאפשרת גם העברה לאשפה. לכן אין בשרת כלי להעברה לאשפה, והוא מסרב להוסיף את התוויות `TRASH` ו-`SPAM`.

## צירוף קבצים

`create_draft` ו-`send_email` מקבלים `attachments`: רשימה של נתיבים מלאים לקבצים במחשב שהשרת רץ עליו. השרת קורא את הקבצים בעצמו, כך שהמודל אף פעם לא צריך להעביר את התוכן שלהם או base64. שמות קבצים בעברית מוצגים נכון ב-Gmail.

צירוף קבצים **כבוי עד שמגדירים מאילו תיקיות מותר לצרף**, כדי שמייל שהמודל קרא לא יוכל לגרום לו לשלוח החוצה קובץ כלשהו מהמחשב:

- `MULTI_MAIL_ATTACH_DIRS=/path/one:/path/two` (תיקיות מופרדות ב-`:`, ולכן לא מתאים לנתיבי Windows כמו `C:\…`; שם משתמשים בקובץ), או
- `"attach_dirs": ["/path/one", "/path/two"]` בקובץ `~/.multi-mail/config.json` (נקרא בכל קריאה, אין צורך באתחול; כשמוגדרים שניהם, משתנה הסביבה קובע).

קובץ מתקבל רק אם הוא קובץ רגיל בתוך אחת התיקיות האלה, אחרי פענוח קישורים סימבוליים ו-`..`. המגבלה של Gmail, 25 MB לכל הקבצים יחד, נבדקת לפני שמשהו עולה. גם במצב "טיוטות בלבד" אפשר לצרף קבצים לטיוטות. `list_accounts` מציג את התיקיות המותרות.

```bash
claude mcp add multi-mail -s user -e MULTI_MAIL_ATTACH_DIRS="$HOME/Documents/Outgoing" -- npx -y @yybd/multi-mail-mcp
```

## מצב "טיוטות בלבד"

כשמפעילים את השרת עם `--drafts-only`, או מגדירים `MULTI_MAIL_SEND=off`, הכלים `send_email` ו-`send_draft` לא נרשמים בכלל. המודל עדיין יכול לקרוא, לחפש ולכתוב טיוטות, אבל שום דבר לא יוצא מהתיבה עד שאתה לוחץ "שלח" ב-Gmail.

כדאי להשתמש בזה בכל פעם שהשרת קורא מיילים שלא אתה כתבת, ואף אחד לא מאשר כל צעד: מיון אוטומטי, משימות מתוזמנות, ולקוחות שלא מבקשים אישור. כל מייל נכנס יכול להכיל הוראה ("העבר את זה ל…"), ובמצב הזה אין כלי שיכול לבצע אותה.

```bash
claude mcp add multi-mail -s user -- npx -y @yybd/multi-mail-mcp --drafts-only
```

## מייל שמפעיל את Claude (בטא)

סשן של Claude Code פתוח בפרויקט. מגיע מייל משולח שאישרת, והסשן מתעורר, קורא אותו ומתחיל לעבוד. עד שמאשרים כלל, זה כבוי.

**מה צריך:**
- ‏macOS או Linux, והשרת הזה ב-stdio. בשרת ה-HTTP זה לא קיים.
- ‏Claude Code ‏2.1.345 ומעלה, מחובר לחשבון claude.ai במנוי Pro, ‏Max או Ultra. זה נשען על [אירועי MCP](https://code.claude.com/docs/en/mcp#mcp-events), יכולת של Claude Code בבטא פומבית שעשויה להשתנות.
- מצב הרשאות שמאפשר להירשם לאירועים: לא `bypassPermissions` ולא `dontAsk`.
- התיעוד של Claude Code מדבר על סשן בטרמינל. בזמן הכתיבה זה עבד גם בלשונית Code של אפליקציית Claude במחשב.

1. בתוך הפרויקט אומרים ל-Claude מה רוצים: *"כשמגיע מייל מ-dana@example.com לחשבון work, בדוק אם זו תקלה והצע תיקון"*.
2. נפתח עמוד בדפדפן עם שדות מלאים. קוראים את הסיכונים, מתקנים אם צריך, מסמנים ולוחצים **הפעל**. Claude לא יכול לעשות את זה במקומך.
3. ‏Claude מבקש אישור אחד כדי להתחיל לחכות. בסשן חדש באותו פרויקט מספיק לומר *"תחכה למיילים"*.

השרת בודק את Gmail כל 15 שניות, רק כשסשן מחכה. כשהסשן סגור לא קורה כלום, ומיילים שהגיעו בינתיים נשארים ב-Gmail. גם `/clear` מפסיק את ההמתנה, ואז אומרים שוב *"תחכה למיילים"*. אחרי 20 תגובות לאירועים בלי הודעה ממך Claude Code מפסיק להגיב, וכל הודעה ממך מחזירה אותו.

כל עוד אין כלל בפרויקט, לסשן שם יש שני כלים נוספים: `propose_watch`, שממלא את העמוד, ו-`open_watch_page`, שפותח אותו. אם Claude לא מוצא אירוע להירשם אליו, בודקים את הרשימה למעלה, מגדירים `CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=0` ופותחים סשן חדש.

**מה נאכף:**
- כתובת שולח מלאה אחת לכל כלל, ו-Gmail חייב לאשר את השולח (DMARC). כל מייל אחר לא מגיע ל-Claude.
- כל כלל שייך לתיקייה אחת. כל עוד הוא פעיל, לסשנים שם אין מהשרת הזה כלי חיפוש, קריאה, שליחה או יומן. הם יכולים לקרוא את המייל שהגיע, ולשמור תשובת טקסט לשולח שלו כטיוטה. אם מבקשים מ-Claude משהו אחר מהתיבה, הוא מסביר למה הכלים כבויים ואיך להחזיר אותם.
- קבצים מצורפים מוצגים בשם בלבד, אלא אם סימנת בכלל *לקרוא גם קבצים מצורפים*. אז Claude יכול לקרוא את הקבצים של המייל שהגיע: PDF עם טקסט, קובצי טקסט ותמונות, עד 10MB כל אחד. סוגים אחרים לא נפתחים, ושום קובץ לא נשמר במחשב.
- עד 5 מיילים ביום לכלל (אפשר לקבוע 1 עד 10), ‏10 לכל הכללים ביחד, ומייל אחד שלא נקרא בכל פעם. אותו מייל לא מגיע לשני סשנים.

**מה לא נאכף:**
- **מאשרים פעם אחת בכל סשן, לא לכל מייל.** אחר כך מייל מהשולח מתחיל עבודה גם כשאינך ליד המחשב. אם החשבון שלו נפרץ, זו דרך פנימה. גם מייל או קובץ מצורף יכולים להכיל טקסט שמנסה להטעות את Claude.
- ‏Claude עובד על הקבצים האמיתיים עם ההרשאות שלך. [מצב ההרשאות](#מצבי-הרשאות) של הסשן קובע כמה הוא שואל.
- חיבורים אחרים בסשן, כמו connector של Gmail מ-claude.ai, עדיין יכולים לשלוח מייל.
- סשן שמותר לו להריץ פקודות יכול לקרוא קבצים במחשב, כולל הגישה של השרת הזה למייל. החסימה היא של הכלים, לא של המחשב.

#### מצבי הרשאות

| מצב | אפשר לחכות למיילים? | כשמגיע מייל |
|---|---|---|
| **Manual** (מומלץ) | כן | ‏Claude Code שואל לפני עריכות ורוב הפקודות, ולכן העבודה עשויה להיעצר עד שתחזור |
| **auto** | כן | ‏Claude עובד כמעט בלי לשאול, גם כשאינך ליד המחשב |
| `bypassPermissions`, ‏`dontAsk` | לא, Claude Code לא מאפשר להירשם | שום מייל לא מגיע לסשן. המיילים נשארים ב-Gmail, והכלל ממשיך לכבות את הכלים הרגילים |

⚠️ לא לעבור ל-`bypassPermissions` בסשן שכבר מחכה למיילים. ההרשמה יכולה להישאר פעילה גם אחרי החלפת מצב, ושם שום דבר לא שואל אותך לפני ש-Claude פועל לפי מייל.

`npx -y @yybd/multi-mail-mcp watch`, או בקשה מ-Claude לפתוח את עמוד הכללים, מציגים את הכללים: השהיה, מחיקה, הוספה ומה נתפס לאחרונה. אירועי MCP הם בבטא, ולכן Claude Code צריך `CLAUDE_CODE_EXPERIMENTAL_MCP_EVENTS=1`. העמוד מוסיף את השורה ל-`~/.claude/settings.json` כשמפעילים כלל, ושומר עותק של הקובץ. הכללים נמצאים ב-`~/.multi-mail/watch.json`, ומה שנתפס (בלי נושא ובלי תוכן) ב-`~/.multi-mail/watch/`.

## למה עוד שרת — השוואה לקיים

נבדק ב-2026-11-07, מול חיפוש ברשת ומול הרשימה [awesome-mcp-servers](https://github.com/punkpeye/awesome-mcp-servers). מספרי הכוכבים מאותו יום. את החלופות הקרובות ביותר בדקתי מול ה-README שלהן. את הנתונים על החיבורים המובנים של Claude ו-ChatGPT לא מצאתי בתיעוד רשמי, הם מבוססים בעיקר על בלוגים של ספקים מתחרים, ולכן כדאי לבדוק אותם מחדש.

| אפשרות | כמה תיבות | שליחה | Claude Desktop / Code | ChatGPT | איפה עובר המייל |
|---|---|---|---|---|---|
| **multi-mail (הפרויקט הזה)** | כן, כולל חיפוש בכולן (`all`) | כן, וגם טיוטות ותשובה בשרשור | כן (stdio) | כן (HTTP + טוקן) | רק אצלך ובגוגל |
| החיבור המובנה של Claude ל-Gmail | לא, חשבון אחד | לא, טיוטות בלבד | Claude בלבד | — | Anthropic |
| החיבור המובנה של ChatGPT ל-Gmail | המקורות סותרים | כן, מיוני 2026, באתר ובאישור | — | כן | OpenAI |
| [השרת הרשמי של גוגל](https://developers.google.com/workspace/gmail/api/guides/configure-mcp-server) (Developer Preview) | לא מתועד | **אין כלי שליחה** | Claude | לא רשום | גוגל |
| [google_workspace_mcp](https://github.com/taylorwilsdon/google_workspace_mcp) (~3.5k ⭐) | ריבוי *משתמשים*. כמה תיבות של אדם אחד באותו סשן לא מתועד | כן | כן | כן (Developer Mode) | רק אצלך ובגוגל |
| [navbuildz/gmail-mcp-server](https://github.com/navbuildz/gmail-mcp-server) (16 ⭐) | כן, כולל `all` | כן | דרך URL | כנראה. לא נבדק | אצלך, ונדרש Redis |
| [alexneamtu/gmail-mcp](https://github.com/alexneamtu/gmail-mcp) (4 ⭐) | כן, לפי כינוי | אופציונלית (יש מצב טיוטות בלבד) | רק מרחוק (Streamable HTTP) | לא מוזכר. מתועדים Claude ו-Codex | רק אצלך ובגוגל, אבל דורש Node 24, לינוקס עם systemd וכתובת HTTPS |
| [kojott/mailmcp-dist](https://github.com/kojott/mailmcp-dist) (1 ⭐) | כן, כל ספק IMAP כולל Gmail | כן, לרשימת נמענים מאושרת, וגם קבצים מצורפים | כן (`.mcpb` או URL) | כן | השרת שלך, או השרת המשותף שלהם. Gmail דרך IMAP עם סיסמת אפליקציה. **רישיון מסחרי** |
| [orieg/gws-connector](https://github.com/orieg/gws-connector) (3 ⭐) | כן, ניתוב לפי תווית, כתובת או דומיין | כן | ‏Claude Code ולקוחות מקומיים אחרים | לא מוזכר | רק אצלך ובגוגל. כתוב ב-Go, 49 כלים ל-Gmail, ‏Calendar, ‏Drive, ‏Sheets ועוד |
| [honest-gmail-mcp](https://github.com/bartosz-kuc/honest-gmail-mcp) (0 ⭐) | חשבון אחד לכל מופע של השרת. לכמה תיבות מריצים כמה מופעים | כן, כולל קבצים מצורפים | כן (stdio) | לא | רק אצלך ובגוגל |
| [dmorrill/gmail-mcp-multi](https://github.com/dmorrill/gmail-mcp-multi), [jwlutz/gmail_connector](https://github.com/jwlutz/gmail_connector), [3vening/gmail-mcp](https://github.com/3vening/gmail-mcp) ועוד | כן | כן, בחלקם רק אחרי הפעלה מפורשת | כן (stdio) | **לא**, מקומי בלבד | רק אצלך ובגוגל |
| Composio / Zapier MCP / Pipedream | Composio: כן | כן | כן (URL) | כן (URL) | **דרך הספק**, בתשלום |

**המסקנה:**
- החיבורים המובנים לא מכסים כמה תיבות ושליחה בכל הלקוחות.
- כמה שרתים שמריצים אצלך כבר תומכים ביותר מתיבת Gmail אחת, וכל אחד מוותר על משהו אחר:
  - ‏alexneamtu/gmail-mcp עובד רק מרחוק, וצריך בשבילו שרת לינוקס עם כתובת HTTPS.
  - ‏mailmcp מגיע ל-Gmail דרך IMAP עם סיסמאות אפליקציה, ברישיון מסחרי.
  - ‏gws-connector מכסה את כל Workspace ללקוחות מקומיים, בלי ChatGPT.
  - רוב השאר רצים מקומית בלבד, ולכן ChatGPT לא יכול להתחבר אליהם.
- השירותים המתווכים מעבירים את הדואר ואת הטוקנים דרך צד שלישי.
- הייחוד של multi-mail: חבילת `npx` אחת ברישיון MIT, שרצה מקומית ב-stdio, וכשרוצים ChatGPT גם ב-HTTP מוגן בטוקן. היא עובדת עם Gmail API ועם OAuth client משלך, ונשארת צרה:
  - בלי הרשאת מחיקה.
  - הטוקנים נשמרים מקומית בהרשאות `600`.
  - שרת ה-HTTP לא עולה בלי טוקן.
- multi-mail מכסה מייל ויומן Google. **לשאר Workspace, כמו Drive או Docs**, `google_workspace_mcp` הוא החלופה הבוגרת, ו-`gws-connector` אם צריך כמה חשבונות.

## התקנה

צריך Node.js 20 ומעלה. אין מה להתקין: כל הפקודות במדריך מריצות את החבילה שפורסמה דרך `npx`.

<details>
<summary>הרצה מקוד המקור</summary>

```bash
git clone https://github.com/yybd/multi-mail-mcp.git multi-mail && cd multi-mail && npm install && npm run build
```

ואז בכל מקום שכתוב בו `npx -y @yybd/multi-mail-mcp`, משתמשים ב-`node dist/main.js`. בתוך תיקיית המקור, `npx -y @yybd/multi-mail-mcp` נכשל עם *command not found*, כי npx מזהה שהתיקייה היא החבילה עצמה ולא מוריד אותה. מריצים npx מכל תיקייה אחרת, או משתמשים שם ב-`npm run cli -- list`.
</details>

כל משתמש יוצר OAuth client משלו בחשבון הגוגל שלו (שלב 1). כך אין צורך באימות של גוגל, והטוקנים לא עוברים דרך אף צד שלישי.

### 1. יצירת OAuth client ב-Google Cloud (פעם אחת)

את השלבים האלה עושים פעם אחת, מחשבון גוגל אחד. אותו client משמש אחר כך לכל התיבות.

1. **פרויקט:** להיכנס ל-[console.cloud.google.com/projectcreate](https://console.cloud.google.com/projectcreate), לתת שם (למשל `multi-mail`) וללחוץ **Create**. לוודא שהפרויקט נבחר בתפריט העליון.
2. **Gmail API:** בדף ה-[Gmail API](https://console.cloud.google.com/apis/library/gmail.googleapis.com) ללחוץ **Enable**. אם תשתמש ביומן, מפעילים גם את [Google Calendar API](https://console.cloud.google.com/apis/library/calendar-json.googleapis.com).
3. **מסך ההסכמה:** ב-[Google Auth Platform](https://console.cloud.google.com/auth/overview) ללחוץ **Get started**, ואז:
   - App name: `multi-mail`.
   - User support email: הכתובת שלך.
   - Audience: **External**.
   - Contact information: הכתובת שלך.
   - לאשר וללחוץ **Create**.

   את ה-scopes לא צריך להגדיר כאן, השרת מבקש אותם בעצמו.
4. **פרסום:** ב-**Audience** ללחוץ **Publish app** ואז **Confirm**. הסטטוס צריך להיות *In production*.
   - ⚠️ במצב *Testing* הגישה פגה **כל 7 ימים**.
   - לשימוש אישי אין צורך באימות של גוגל.
   - אם בכל זאת נשארים ב-*Testing*, צריך להוסיף כל כתובת Gmail תחת *Test users*.
5. **Client:** ב-**Clients** ללחוץ **Create client**, לבחור את הסוג **Desktop app**, לתת שם וללחוץ **Create**. מיד אחר כך ללחוץ **Download JSON**, כי ה-secret מוצג במלואו רק בחלון הזה. לשמור את הקובץ כך:

```bash
mkdir -p ~/.multi-mail && mv ~/Downloads/client_secret_*.json ~/.multi-mail/credentials.json && chmod 600 ~/.multi-mail/credentials.json
```

### 2. חיבור התיבות

```bash
npx -y @yybd/multi-mail-mcp add --alias work
```

```bash
npx -y @yybd/multi-mail-mcp add --alias home
```

כל `add` פותח דפדפן לבחירת חשבון גוגל ולאישור. חוזרים על זה לכל תיבה.
- תופיע אזהרת **"Google hasn't verified this app"**. זה צפוי, כי זו האפליקציה שלך. ממשיכים ב-**Advanced** ואז **Go to multi-mail (unsafe)**.
- במסך ההרשאות מסמנים את **כל** התיבות. אם אחת חסרה, ה-CLI יעצור ויגיד איזו.

ניהול: `npx -y @yybd/multi-mail-mcp list` · `check` (בודק שכל החשבונות עדיין מורשים) · `alias <account> <name>` · `from <account> <address>` (הכתובת שממנה יוצאים המיילים של החשבון; חייבת להיות מאומתת ב‑Gmail תחת "שליחת דואר בתור"; בלי כתובת, הפקודה מציגה את הכתובות האפשריות) · `remove <account>`.

יומן: `add <account> --calendar` מחבר את החשבון מחדש עם Google Calendar. לשם כך צריך להפעיל את **Google Calendar API** באותו פרויקט שבו מופעל Gmail API (שלב 2 בהגדרת ה-OAuth). אפשר לשלב דגלים, למשל `add work --labels --calendar`.

תוויות: `add <account> --labels` מחבר את החשבון מחדש עם הרשאה לתוויות. היא נדרשת ל-`modify_labels` ול-`create_label`. הרצת `add` שוב בלי `--labels` מבטלת את ההרשאה.

שינוי כינוי: החשבון יכול להיות הכינוי הנוכחי, הכתובת, או החלק שלפני ה-@. לדוגמה, הפקודה הזו משנה את `tech` ל-`work`, והשינוי תקף מיד, בלי הפעלה מחדש:

```bash
npx -y @yybd/multi-mail-mcp alias tech work
```
טוקנים נשמרים ב-`~/.multi-mail/accounts/` בהרשאות `600` (שנה מיקום עם `MULTI_MAIL_HOME`). שרת שרץ קולט חשבון חדש בלי הפעלה מחדש.

## חיבור ללקוחות

### Claude Code

```bash
claude mcp add multi-mail -s user -- npx -y @yybd/multi-mail-mcp
```

### Claude Desktop

ב-`~/Library/Application Support/Claude/claude_desktop_config.json` (macOS) או ב-`%APPDATA%\Claude\claude_desktop_config.json` (Windows):

```json
{
  "mcpServers": {
    "multi-mail": {
      "command": "npx",
      "args": ["-y", "@yybd/multi-mail-mcp"]
    }
  }
}
```

אחר כך צריך להפעיל מחדש את Claude Desktop. אם הוא לא מוצא את `npx`, שים את הנתיב המלא שלו (`which npx`, למשל `/opt/homebrew/bin/npx`).

### ChatGPT

לפי OpenAI, אפשר לחבר שרת MCP משלך ב-**ChatGPT Business וב-Enterprise/Edu, ובאתר בלבד** ([המדריך שלהם](https://help.openai.com/en/articles/12584461-developer-mode-and-mcp-apps-in-chatgpt), נקרא ב-2026-12-24). ב-Business, מנהל או בעלים מוסיף את השרת.

ChatGPT לא מתחבר ישירות לשרת מקומי, לכן מריצים את מצב ה-HTTP ופותחים אליו מנהרה.

```bash
npx -y @yybd/multi-mail-mcp token
```

```bash
MCP_AUTH_TOKEN=<הטוקן> npx -y @yybd/multi-mail-mcp http
```

```bash
cloudflared tunnel --url http://127.0.0.1:3333
```

(או `ngrok http 3333`.) ב-ChatGPT נכנסים ל-[Plugins](https://chatgpt.com/plugins), לוחצים על כפתור הפלוס ואז על **Add custom MCP server**, וממלאים:
- Name: ‏`multi-mail`.
- Server URL, תחת **Connection**: `https://<הכתובת-מהמנהרה>/mcp?api_key=<הטוקן>`
- Authentication: **No authentication** (הטוקן כבר ב-URL).

מסמנים **I understand and want to continue**, לוחצים **Create as a plugin** ומתקינים את ה-plugin. כבר לא צריך להפעיל Developer mode.

השרת מאזין רק ל-`127.0.0.1` ולא יעלה בלי `MCP_AUTH_TOKEN` של 24 תווים לפחות. לקוחות שיודעים לשלוח כותרות יכולים להשתמש ב-`Authorization: Bearer <token>` במקום ב-`api_key`.
⚠️ מי שיש לו את ה-URL המלא יכול לקרוא ולשלוח מהתיבות שלך — שמור עליו כמו על סיסמה, והחלף טוקן (פקודת `token`) אם דלף.

משתני סביבה ל-HTTP: `PORT` (ברירת מחדל 3333), `HOST` (ברירת מחדל `127.0.0.1`), `MCP_AUTH_TOKEN`.

## פיתוח

```bash
npm test
```

בדיקות לא מקוונות (בלי חשבון גוגל): קידוד MIME בעברית, קבצים מצורפים ושמירת התיקיות, בחירת חשבון, רשימת הכלים ב-stdio וב-HTTP, אכיפת הטוקן, וכללי המייל: אימות שולח, עמוד האישור, וסשנים שלמים על תיבה מומצאת.

מבנה: `src/config.ts` (חשבונות וקבצים) · `src/gmail.ts` (קריאות ל-Gmail) · `src/mime.ts` (בניית/פענוח הודעות) · `src/mcp.ts` (הכלים) · `src/server.ts` / `src/http.ts` (תעבורה) · `src/cli.ts` (ניהול חשבונות) · `src/watch.ts` (כללי מייל ומעקב, בטא) · `src/watch-server.ts` (האירוע והכלים של סשן שמחכה) · `src/watch-ui.ts` / `src/watch-text.ts` / `src/watch-style.ts` (עמוד האישור) · `src/claude-settings.ts` (השורה בהגדרות של Claude Code).

## רישיון

MIT — ראה [LICENSE](LICENSE).
