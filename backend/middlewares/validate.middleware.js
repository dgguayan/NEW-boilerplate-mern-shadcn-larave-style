import * as apiResponse from '../utils/apiResponse.js';

// Usage: validate(schema) — schema is a Joi object schema; validate(schema, 'query') checks the query string
const validate = (schema, source = 'body') => (req, res, next) => {
  const { error, value } = schema.validate(req[source], { abortEarly: false, stripUnknown: true });
  if (error) {
    const errors = error.details.map((d) => d.message.replace(/"/g, "'"));
    return apiResponse.error(res, 'Validation failed', 422, errors);
  }
  // Use the sanitized value so unknown fields (e.g. tenantId, deleted) never reach services
  req[source] = value;
  next();
};

export default validate;
