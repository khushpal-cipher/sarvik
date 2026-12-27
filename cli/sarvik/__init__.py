# The folder name is the product's short name (src/brand.js SLUG; cli/tests checks they agree). Nothing else spells it out.
__version__ = '0.1.0'
SLUG = __name__
NAME = SLUG.capitalize()
ENV = SLUG.upper() + '_'
