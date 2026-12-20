// Tells the page which voice features are available. Never returns the key itself.
module.exports = (req, res) => {
  const hasKey = !!process.env.GNANI_API_KEY;
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).json({ stt: hasKey, tts: hasKey });
};
