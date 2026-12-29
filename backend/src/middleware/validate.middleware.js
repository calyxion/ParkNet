const validate = (schema) => (req, res, next) => {
  try {
    const parsed = schema.parse({
      body: req.body,
      query: req.query,
      params: req.params,
    });

    if (parsed.body) req.body = parsed.body; // drops unknown fields (blocks mass assignment)

    next();
  } catch (err) {
    return res.status(422).json({
      success: false,
      message: 'Validation Error',
      errors: err.issues,
    });
  }
};

module.exports = validate;
