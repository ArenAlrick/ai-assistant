# Request to setting

| The user says | Path | Value |
| --- | --- | --- |
| "Don't bug me after 9pm" | notifications.quietStart | "21:00" |
| "Start reminders at 6:30am" | notifications.quietEnd | "06:30" |
| "Fewer reminders" | notifications.maxPerDay | e.g. 5 |
| "Remind me 90 days before birthdays" | occasions.firstReminderDays | 90 |
| "Skip Memorial Day" | occasions.holidays.memorial_day | false |
| "Ask about groceries at 6" | meals.groceryCheckTime | "18:00" |
| "Plan meals on Fridays" | meals.planDay | "friday" |
| "Dark mode" | appearance.theme | "dark" |
| "Make it more compact" | appearance.density | "compact" |
| "Call yourself Juniper" | general.assistantName | "Juniper" |
| "Use Claude for chat" | models.chat | "anthropic/claude-sonnet-5.5" (check the model list) |
| "Budget $40 a month" | models.monthlyCapUsd | 40 (confirm first) |
| "Don't email the meal plan" | meals.emailPlan | false |
| "Email the plan to my other address" | meals.emailTo | "address they give" |
| "Tell me about tomorrow's events at 6 instead" | calendarReminders.tomorrowTime | "18:00" |
| "Remind me 30 minutes before appointments" | calendarReminders.beforeEach, calendarReminders.beforeMinutes | true, 30 |
| "Also give me planning reminders for birthdays on the calendar" | calendarReminders.prepWords | add "birthday" to the list |
