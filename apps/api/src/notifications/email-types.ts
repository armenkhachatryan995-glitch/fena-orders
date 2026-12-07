/** `EmailNotification.type` of the confirmation a paid order gets. */
export const ORDER_CONFIRMATION_EMAIL = 'order_confirmation';

/**
 * `SystemSetting` key of the demo switch: while its value is `on`, every send
 * fails on purpose so that retries can be watched.
 */
export const EMAIL_FAILURE_MODE_SETTING = 'email_failure_mode';

/**
 * `lastError` of a confirmation that will never be sent because the order was
 * refunded before it went out: "your order is confirmed" would be false.
 */
export const NOT_SENT_ORDER_REFUNDED = 'Not sent: the order was refunded first';
