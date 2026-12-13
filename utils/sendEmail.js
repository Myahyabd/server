const nodemailer = require('nodemailer');

const getSmtpConfig = () => {
  const host = process.env.SMTP_HOST || process.env.EMAIL_HOST || 'smtp.gmail.com';
  const port = Number(process.env.SMTP_PORT || process.env.EMAIL_PORT) || 587;
  const user = process.env.SMTP_USER || process.env.EMAIL_USER;
  const pass = process.env.SMTP_PASS || process.env.EMAIL_PASS;
  const fromAddress = process.env.EMAIL_FROM || (user ? `"Nus Haat" <${user}>` : '"Nus Haat" <noreply@nushaat.com>');
  const receiver = process.env.EMAIL_RECEIVER || user;

  return { host, port, user, pass, fromAddress, receiver };
};

const createTransporter = ({ host, port, user, pass }) => {
  return nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    auth: {
      user,
      pass,
    },
  });
};

/**
 * Sends a 6-digit OTP email for registration verification or password reset.
 * @param {string} email - Recipient email address.
 * @param {string} otp - 6-digit OTP code.
 * @param {'register'|'reset-password'} purpose - OTP purpose.
 */
const sendOtpEmail = async (email, otp, purpose = 'register') => {
  const { host, port, user, pass, fromAddress } = getSmtpConfig();

  if (!user || !pass) {
    console.warn('[SMTP Notice] SMTP_USER and SMTP_PASS are not configured. OTP email skipped.');
    return false;
  }

  const isReset = purpose === 'reset-password';
  const title = isReset ? 'Password Reset Verification' : 'Email Verification Code';
  const subtitle = isReset
    ? 'Use the code below to reset your Nus Haat account password.'
    : 'Welcome to Nus Haat! Use the verification code below to complete your registration.';

  try {
    const transporter = createTransporter({ host, port, user, pass });

    const mailOptions = {
      from: fromAddress,
      to: email,
      subject: isReset
        ? `Nus Haat Password Reset Code: ${otp}`
        : `Nus Haat Verification Code: ${otp}`,
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 560px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 12px; overflow: hidden; background-color: #ffffff;">
          <div style="background-color: #143D60; color: #ffffff; padding: 24px; text-align: center;">
            <h1 style="margin: 0; font-size: 24px; font-weight: 900; letter-spacing: 0.5px;">Nus Haat</h1>
            <p style="margin: 6px 0 0 0; font-size: 12px; color: #A0C878; font-weight: bold; text-transform: uppercase; letter-spacing: 1px;">
              ${title}
            </p>
          </div>
          <div style="padding: 28px 24px; color: #334155; line-height: 1.6;">
            <p style="margin: 0 0 16px 0; font-size: 15px;">Hello,</p>
            <p style="margin: 0 0 24px 0; font-size: 14px;">${subtitle}</p>
            <div style="background-color: #f8fafc; border: 1px dashed #94a3b8; border-radius: 10px; padding: 18px; text-align: center; margin-bottom: 24px;">
              <span style="display: inline-block; font-size: 32px; font-weight: 800; letter-spacing: 8px; color: #143D60; font-family: monospace;">
                ${otp}
              </span>
            </div>
            <p style="margin: 0 0 8px 0; font-size: 13px; color: #64748b;">
              This code is valid for <strong>10 minutes</strong>. Do not share this code with anyone.
            </p>
            <p style="margin: 0; font-size: 12px; color: #94a3b8;">
              If you did not request this code, you can safely ignore this email.
            </p>
          </div>
          <div style="background-color: #f1f5f9; padding: 14px; text-align: center; font-size: 11px; color: #94a3b8; border-top: 1px solid #e2e8f0;">
            &copy; ${new Date().getFullYear()} Nus Haat. All rights reserved.
          </div>
        </div>
      `,
    };

    const info = await transporter.sendMail(mailOptions);
    console.log(`[SMTP Success] OTP email sent to ${email}. Message ID: ${info.messageId}`);
    return true;
  } catch (error) {
    console.error('[SMTP Error] Failed to send OTP email:', error);
    throw new Error('Failed to send OTP email');
  }
};

/**
 * Sends an email alert to the admin about a new order.
 * @param {Object} order - The created order document populated with details.
 */
const sendNewOrderAlert = async (order) => {
  const { host, port, user, pass, fromAddress, receiver } = getSmtpConfig();

  // If email configuration is missing, print warning and return safely (don't crash the server)
  if (!user || !pass) {
    console.log('\x1b[33m%s\x1b[0m', '[SMTP Notice] SMTP_USER and SMTP_PASS are not configured in .env. Order alert email skipped.');
    return;
  }

  try {
    const transporter = createTransporter({ host, port, user, pass });

    const orderItemsHtml = order.orderItems
      .map(
        (item) => `
      <tr>
        <td style="padding: 10px; border-bottom: 1px solid #eee; text-align: left;">
          ${item.name} ${item.variantName ? `(${item.variantName})` : ''}
        </td>
        <td style="padding: 10px; border-bottom: 1px solid #eee; text-align: center;">
          ${item.qty}
        </td>
        <td style="padding: 10px; border-bottom: 1px solid #eee; text-align: right;">
          ৳${item.price}
        </td>
        <td style="padding: 10px; border-bottom: 1px solid #eee; text-align: right; font-weight: bold;">
          ৳${item.price * item.qty}
        </td>
      </tr>`
      )
      .join('');

    const invoiceNo = order._id.toString().slice(-8).toUpperCase();
    const orderDate = new Date(order.createdAt).toLocaleString('bn-BD');

    const mailOptions = {
      from: fromAddress,
      to: receiver,
      subject: `🚨 New Order Received! Invoice #${invoiceNo}`,
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 12px; overflow: hidden; box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.05);">
          <!-- Header -->
          <div style="background-color: #143D60; color: white; padding: 25px; text-align: center;">
            <h1 style="margin: 0; font-size: 24px; font-weight: 900;">Nus Haat</h1>
            <p style="margin: 5px 0 0 0; font-size: 13px; color: #A0C878; font-weight: bold; text-transform: uppercase; letter-spacing: 1px;">
              New Order Notification
            </p>
          </div>
          
          <!-- Content Body -->
          <div style="padding: 25px; color: #334155; line-height: 1.5;">
            <h2 style="color: #0f172a; margin-top: 0; font-size: 18px; border-bottom: 2px solid #f1f5f9; pb-8px; padding-bottom: 8px;">Order Details</h2>
            <p style="margin: 8px 0;"><strong>Invoice No:</strong> #${invoiceNo}</p>
            <p style="margin: 8px 0;"><strong>Date:</strong> ${orderDate}</p>
            <p style="margin: 8px 0;"><strong>Payment Method:</strong> ${order.paymentMethod ? order.paymentMethod.toUpperCase() : 'N/A'}</p>
            
            <!-- Shipping Details -->
            <h3 style="color: #143D60; margin: 20px 0 10px 0; font-size: 15px; border-bottom: 1px solid #f1f5f9; padding-bottom: 5px;">
              Customer Info & Shipping Address
            </h3>
            <p style="margin: 5px 0;"><strong>Name:</strong> ${order.shippingAddress?.fullName}</p>
            <p style="margin: 5px 0;"><strong>Phone:</strong> ${order.shippingAddress?.phone}</p>
            ${order.shippingAddress?.alternativePhone ? `<p style="margin: 5px 0;"><strong>Alt Phone:</strong> ${order.shippingAddress.alternativePhone}</p>` : ''}
            <p style="margin: 5px 0;"><strong>Address:</strong> ${order.shippingAddress?.address}</p>
            <p style="margin: 5px 0;"><strong>Location:</strong> ${order.shippingAddress?.thana}, ${order.shippingAddress?.district}, ${order.shippingAddress?.division || ''}</p>
            ${order.shippingAddress?.courier ? `<p style="margin: 5px 0;"><strong>Courier:</strong> ${order.shippingAddress.courier}</p>` : ''}
            
            <!-- Items Table -->
            <h3 style="color: #143D60; margin: 25px 0 10px 0; font-size: 15px; border-bottom: 1px solid #f1f5f9; padding-bottom: 5px;">
              Items List
            </h3>
            <table style="width: 100%; border-collapse: collapse; font-size: 13px; margin-bottom: 20px;">
              <thead>
                <tr style="background-color: #f8fafc; color: #64748b; font-weight: bold; border-bottom: 2px solid #e2e8f0;">
                  <th style="padding: 10px; text-align: left;">Product</th>
                  <th style="padding: 10px; text-align: center; width: 50px;">Qty</th>
                  <th style="padding: 10px; text-align: right; width: 80px;">Price</th>
                  <th style="padding: 10px; text-align: right; width: 100px;">Total</th>
                </tr>
              </thead>
              <tbody>
                ${orderItemsHtml}
              </tbody>
            </table>
            
            <!-- Invoice Totals -->
            <div style="background-color: #f8fafc; border-radius: 8px; padding: 15px; font-size: 13px; margin-top: 15px; border: 1px solid #f1f5f9;">
              <div style="display: flex; justify-content: space-between; margin-bottom: 8px;">
                <span style="color: #64748b;">Subtotal:</span>
                <span style="font-weight: bold;">৳${order.totalPrice - (order.deliveryCharge || 0) + (order.couponDiscount || 0) + (order.referralDiscount || 0) - (order.codCharge || 0)}</span>
              </div>
              ${order.couponDiscount > 0 ? `
              <div style="display: flex; justify-content: space-between; margin-bottom: 8px; color: #e11d48;">
                <span>Coupon Discount:</span>
                <span>-৳${order.couponDiscount}</span>
              </div>` : ''}
              ${order.referralDiscount > 0 ? `
              <div style="display: flex; justify-content: space-between; margin-bottom: 8px; color: #4f46e5;">
                <span>Referral Discount:</span>
                <span>-৳${order.referralDiscount}</span>
              </div>` : ''}
              <div style="display: flex; justify-content: space-between; margin-bottom: 8px;">
                <span style="color: #64748b;">Delivery Charge:</span>
                <span style="font-weight: bold;">৳${order.deliveryCharge || 0}</span>
              </div>
              ${order.codCharge > 0 ? `
              <div style="display: flex; justify-content: space-between; margin-bottom: 8px;">
                <span style="color: #64748b;">COD Charge:</span>
                <span style="font-weight: bold;">৳${order.codCharge}</span>
              </div>` : ''}
              <div style="display: flex; justify-content: space-between; padding-top: 10px; border-top: 1px solid #e2e8f0; font-size: 15px; font-weight: bold; color: #143D60;">
                <span>Grand Total:</span>
                <span>৳${order.totalPrice}</span>
              </div>
            </div>
            
            ${order.notes ? `
            <div style="margin-top: 20px; padding: 12px; background-color: #fffbeb; border: 1px solid #fef3c7; border-radius: 8px;">
              <strong style="color: #b45309; font-size: 12px; display: block; text-transform: uppercase;">Customer Notes:</strong>
              <p style="margin: 5px 0 0 0; font-size: 13px; color: #78350f; font-style: italic;">"${order.notes}"</p>
            </div>` : ''}
          </div>
          
          <!-- Footer -->
          <div style="background-color: #f1f5f9; padding: 15px; text-align: center; font-size: 11px; color: #94a3b8; border-top: 1px solid #e2e8f0;">
            This is an automated order alert sent to you by the Nus Haat system.
          </div>
        </div>
      `,
    };

    const info = await transporter.sendMail(mailOptions);
    console.log(`[SMTP Success] Order notification email sent to ${receiver}. Message ID: ${info.messageId}`);
  } catch (error) {
    console.error('[SMTP Error] Failed to send order notification email:', error);
  }
};

/**
 * Sends a due bill alert to the admin when an order's payment is due.
 * @param {Object} order - The order document containing due details.
 */
const sendDueBillAlert = async (order) => {
  const { host, port, user, pass, fromAddress, receiver } = getSmtpConfig();

  if (!user || !pass) {
    console.log('\x1b[33m%s\x1b[0m', '[SMTP Notice] SMTP_USER and SMTP_PASS are not configured. Due bill alert email skipped.');
    return;
  }

  try {
    const transporter = createTransporter({ host, port, user, pass });

    const invoiceNo = order._id.toString().slice(-8).toUpperCase();
    const dueDateStr = new Date(order.dueDate).toLocaleDateString('bn-BD');

    const mailOptions = {
      from: fromAddress,
      to: receiver,
      subject: `🚨 Due Bill Alert! Invoice #${invoiceNo} is due today`,
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 12px; overflow: hidden; box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.05);">
          <!-- Header -->
          <div style="background-color: #e11d48; color: white; padding: 25px; text-align: center;">
            <h1 style="margin: 0; font-size: 24px; font-weight: 900;">Nus Haat</h1>
            <p style="margin: 5px 0 0 0; font-size: 13px; color: #ffe4e6; font-weight: bold; text-transform: uppercase; letter-spacing: 1px;">
              Due Bill Alert
            </p>
          </div>
          
          <!-- Content Body -->
          <div style="padding: 25px; color: #334155; line-height: 1.5;">
            <h2 style="color: #0f172a; margin-top: 0; font-size: 18px; border-bottom: 2px solid #f1f5f9; padding-bottom: 8px;">Remaining Payment Due Today!</h2>
            <p style="margin: 8px 0;"><strong>Invoice No:</strong> #${invoiceNo}</p>
            <p style="margin: 8px 0;"><strong>Due Date:</strong> ${dueDateStr}</p>
            <p style="margin: 8px 0; color: #e11d48; font-size: 16px;"><strong>Due Amount:</strong> ৳${order.dueAmount}</p>
            <p style="margin: 8px 0;"><strong>Total Price:</strong> ৳${order.totalPrice}</p>
            <p style="margin: 8px 0;"><strong>Amount Paid so far:</strong> ৳${order.amountPaid}</p>
            
            <!-- Customer Info -->
            <h3 style="color: #143D60; margin: 20px 0 10px 0; font-size: 15px; border-bottom: 1px solid #f1f5f9; padding-bottom: 5px;">
              Customer Info
            </h3>
            <p style="margin: 5px 0;"><strong>Name:</strong> ${order.shippingAddress?.fullName}</p>
            <p style="margin: 5px 0;"><strong>Phone:</strong> ${order.shippingAddress?.phone}</p>
            <p style="margin: 5px 0;"><strong>Address:</strong> ${order.shippingAddress?.address}</p>
            <p style="margin: 5px 0;"><strong>Location:</strong> ${order.shippingAddress?.thana}, ${order.shippingAddress?.district}, ${order.shippingAddress?.division || ''}</p>
          </div>
          
          <!-- Footer -->
          <div style="background-color: #f1f5f9; padding: 15px; text-align: center; font-size: 11px; color: #94a3b8; border-top: 1px solid #e2e8f0;">
            This is an automated due bill alert sent to you by the Nus Haat system.
          </div>
        </div>
      `,
    };

    const info = await transporter.sendMail(mailOptions);
    console.log(`[SMTP Success] Due bill notification email sent to ${receiver}. Message ID: ${info.messageId}`);
  } catch (error) {
    console.error('[SMTP Error] Failed to send due bill notification email:', error);
  }
};

module.exports = {
  sendOtpEmail,
  sendNewOrderAlert,
  sendDueBillAlert,
};
