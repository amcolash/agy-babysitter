import { Router } from 'express';
import {
  getVapidPublicKey,
  addSubscription,
  removeSubscription,
  sendPushNotification
} from '../pushManager.js';

const router = Router();

router.get('/push/vapid-public-key', (req, res) => {
  res.json({ publicKey: getVapidPublicKey() });
});

router.post('/push/subscribe', (req, res) => {
  const subscription = req.body?.subscription || req.body;
  if (!addSubscription(subscription)) {
    return res.status(400).json({ error: 'Invalid push subscription' });
  }
  res.json({ ok: true });
});

router.post('/push/unsubscribe', (req, res) => {
  const endpoint = req.body?.endpoint;
  if (!endpoint) {
    return res.status(400).json({ error: 'Missing endpoint' });
  }
  removeSubscription(endpoint);
  res.json({ ok: true });
});

router.post('/push/test', async (req, res) => {
  const endpoint = req.body?.endpoint || null;
  const result = await sendPushNotification(
    {
      title: 'agy',
      body: 'Push notifications are working!',
      session: null,
      state: 'test',
      tag: 'agy-test'
    },
    { bypassThrottle: true, targetEndpoint: endpoint }
  );
  res.json({ ok: true, ...result });
});

export default router;
