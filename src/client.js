window.__ModuleLoader__.load({
  id: "dsh-auto-guard",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

    var React = require("react");

    function AutoGuardCommandRow(props) {
      var node = props.node;
      var text = (node.outcome && node.outcome.text) || node.args || "";
      return React.createElement(
        "div",
        {
          style: {
            padding: "4px 12px",
            fontSize: "13px",
            lineHeight: "20px",
            color: "var(--dsw-alias-label-secondary, #61666b)"
          }
        },
        text
      );
    }

    function apply(ctx) {
      ctx.slots.inject("conversation.chat.commandview", function () {
        return ctx.slots.register(
          { name: "conversation.chat.commandview", key: "auto-guard" },
          AutoGuardCommandRow
        );
      });
    }

    exports.apply = apply;
    exports.inject = ["slots"];
    return module.exports;
  }
});
